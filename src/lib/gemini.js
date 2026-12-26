import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase';
import { logErrorToAdmin, logIAScanFailure } from '../utils/errorReporting';


const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);

const generateGeminiContent = functions
    ? httpsCallable(functions, 'generateGeminiContent')
    : null;

const normalizeImageMimeType = (file) => {
    const rawType = (file?.type || '').toLowerCase();
    if (ALLOWED_IMAGE_TYPES.has(rawType)) return rawType;

    const name = (file?.name || '').toLowerCase();
    if (name.endsWith('.png')) return 'image/png';
    if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';

    return 'image/jpeg';
};

async function fetchWithRetry(contents, { retries = 1, onFinalFailure, component = 'Gemini' } = {}) {
    const delays = [1000, 2000, 4000, 8000, 16000];

    if (!generateGeminiContent) {
        const keyError = new Error('Gemini backend is not initialized');
        void logErrorToAdmin({ type: 'CRITICAL_ERROR', message: keyError.message, component });
        if (onFinalFailure) await onFinalFailure(keyError);
        throw keyError;
    }

    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const result = await generateGeminiContent({ contents, component });
            if (!result.data?.text) throw new Error('Respuesta vacía del backend de Gemini');
            return result.data.text;
        } catch (error) {
            if (attempt === retries || error.code !== 'functions/unavailable') {
                void logErrorToAdmin({
                    type: 'CRITICAL_ERROR',
                    message: error.message,
                    component
                });
                if (onFinalFailure) await onFinalFailure(error);
                throw error;
            }
            const delay = delays[attempt] ?? delays[delays.length - 1];
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
}

/**
 * Convert a File object to a Gemini-compatible inline data part
 */
async function fileToGenerativePart(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const base64Data = reader.result.split(',')[1];
            resolve({
                inlineData: {
                    data: base64Data,
                    mimeType: normalizeImageMimeType(file),
                },
            });
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

/**
 * Scan a receipt/invoice image using Gemini AI and extract structured data
 * @param {File} file - The image file to scan
 * @returns {Promise<Object>} - Extracted receipt data
 */
export async function scanReceiptWithAI(file) {

    const imagePart = await fileToGenerativePart(file);

    const prompt = `Analiza esta imagen de factura, recibo o ticket y extrae TODOS los datos visibles.

Responde ÚNICAMENTE con un objeto JSON válido (sin markdown, sin backticks, sin texto adicional) con esta estructura exacta:

{
  "monto": <número decimal del monto total/importe a pagar, e.g. 100.00>,
  "moneda": "<código de moneda detectado, e.g. DOP, USD, RD$>",
  "comercio": "<nombre del comercio, empresa o establecimiento>",
  "rnc": "<número RNC o identificación fiscal si aparece, o null>",
  "operador": "<nombre del operador/cajero si aparece, o null>",
  "ubicacion": "<ubicación, estación, dirección o sucursal si aparece, o null>",
  "numeroTicket": "<número de ticket, factura o comprobante si aparece, o null>",
  "fecha": "<Busca explícitamente la fecha de la factura, recibo o compra (ej. 'Fecha', 'Fecha de Emisión', 'Date'). Devuélvela en formato estricto YYYY-MM-DD. Si no hay ninguna visible, responde null>",
  "hora": "<hora en formato HH:MM:SS si aparece, o null>",
  "detalles": "<cualquier otro detalle relevante como tipo de vehículo, sentido, items comprados, etc., o null>",
  "categoriasSugeridas": ["<sugerencia1>", "<sugerencia2>"],
  "confianza": <número de 0 a 1 indicando qué tan seguro estás de la lectura>
}

Reglas:
- El monto DEBE ser un número, no un string. Si hay múltiples montos, usa el TOTAL o IMPORTE.
- Si no puedes leer un campo, usa null.
- Para categoriasSugeridas, sugiere entre estas opciones: Comida, Transporte, Renta, Servicios, Ocio, Salud, Educación, Ahorro, Otros.
- La fecha debe estar en formato YYYY-MM-DD (convierte cualquier formato encontrado).
- Responde SOLO con el JSON, nada más.`;

    const contents = [{ parts: [{ text: prompt }, imagePart] }];
    const responseText = await fetchWithRetry(contents, {
        retries: 1,
        component: 'ScannerIA',
        onFinalFailure: (error) => logIAScanFailure({
            errorMessage: error?.message || 'Unknown error',
        }),
    });

    // Parse the JSON response — handle possible markdown wrapping
    let cleanedText = responseText.trim();
    // Remove markdown code block if present
    if (cleanedText.startsWith('```')) {
        cleanedText = cleanedText.replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```\s*$/, '');
    }

    let parsed;
    try {
        parsed = JSON.parse(cleanedText);
    } catch {
        console.error('Gemini response was not valid JSON:', responseText);
        // Try to extract JSON from the response
        const jsonMatch = cleanedText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            parsed = JSON.parse(jsonMatch[0]);
        } else {
            throw new Error('No se pudo interpretar la respuesta de la IA');
        }
    }

    // Normalize and validate the parsed data
    return {
        amount: typeof parsed.monto === 'number' && parsed.monto > 0 ? parsed.monto : null,
        currency: parsed.moneda || 'DOP',
        merchant: parsed.comercio || null,
        rnc: parsed.rnc || null,
        operator: parsed.operador || null,
        location: parsed.ubicacion || null,
        ticketNumber: parsed.numeroTicket || null,
        date: parsed.fecha || null,
        time: parsed.hora || null,
        details: parsed.detalles || null,
        suggestedCategories: Array.isArray(parsed.categoriasSugeridas) ? parsed.categoriasSugeridas : [],
        confidence: typeof parsed.confianza === 'number' ? parsed.confianza : 0,
        rawResponse: parsed,
    };
}

/**
 * Map AI-suggested categories to app categories
 */
const CATEGORY_MAP = {
    comida: 'Comida',
    alimentacion: 'Comida',
    restaurante: 'Comida',
    transporte: 'Transporte',
    peaje: 'Transporte',
    gasolina: 'Transporte',
    combustible: 'Transporte',
    taxi: 'Transporte',
    uber: 'Transporte',
    renta: 'Renta',
    alquiler: 'Renta',
    vivienda: 'Renta',
    servicios: 'Servicios',
    luz: 'Servicios',
    agua: 'Servicios',
    internet: 'Servicios',
    ocio: 'Ocio',
    entretenimiento: 'Ocio',
    salud: 'Salud',
    farmacia: 'Salud',
    medico: 'Salud',
    educacion: 'Educación',
    educación: 'Educación',
    ahorro: 'Ahorro',
    otros: 'Otros',
};

/**
 * Get the best matching app category from AI suggestions
 */
export function getBestCategory(suggestedCategories) {
    if (!Array.isArray(suggestedCategories) || suggestedCategories.length === 0) {
        return null;
    }

    for (const suggestion of suggestedCategories) {
        const key = suggestion.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (CATEGORY_MAP[key]) {
            return CATEGORY_MAP[key];
        }
        // Try partial match
        for (const [mapKey, mapValue] of Object.entries(CATEGORY_MAP)) {
            if (key.includes(mapKey) || mapKey.includes(key)) {
                return mapValue;
            }
        }
    }

    return suggestedCategories[0] || null;
}

// Deliberately restricted to derived percentages or comparison outcomes.
// All currency values and projections shown in the interface are local.
export async function explainAnalysis(kind, data) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Sin conexión.');
    const {advisorMetrics, parseAdvice} = await import('../utils/advisor.js');
    const prompt = [
        'Explica estos indicadores de Freenanzas en español sencillo y sin inventar datos.',
        'Los valores nulos significan que faltan datos. Las comparaciones son simulaciones.',
        'No incluyas números, importes, enlaces, promesas de ahorro ni órdenes de pago.',
        'Devuelve solo un objeto JSON con resumen de dos frases y tips como lista de dos acciones prudentes.',
        JSON.stringify(advisorMetrics(kind, data)),
    ].join('\n');
    const text = await fetchWithRetry([{parts:[{text:prompt}]}],
        {component:kind === 'debt' ? 'LoanStrategyAI' : kind === 'purchase' ? 'PreventiveAI' : 'SpendingAI', retries:0});
    return parseAdvice(text);
}

/**
 * Calculate recommended savings based on adaptive 50/30/20 rule.
 * If debt is high, minimum 5% savings. Otherwise target 20%.
 */
export function calcAhorroRecomendado(income, totalDeuda) {
    if (!income || income <= 0) return 0;
    const ratioDeuda = totalDeuda / income;
    if (ratioDeuda > 0.6) return Math.round(income * 0.05);
    if (ratioDeuda > 0.4) return Math.round(income * 0.10);
    if (ratioDeuda > 0.2) return Math.round(income * 0.15);
    return Math.round(income * 0.20);
}

/**
 * Fallback static insights in case Gemini API fails
 */
const FALLBACK_INSIGHTS = [
    "Un presupuesto es decir a tu dinero a dónde ir en lugar de preguntarte a dónde fue.",
    "El 1% administra su dinero en frío, antes de gastarlo.",
    "No ahorres lo que te queda después de gastar; gasta lo que te queda después de ahorrar.",
    "La riqueza no es cuánto dinero ganas, sino cuánto conservas y haces crecer.",
    "Págate a ti mismo primero. Es la regla número uno de las finanzas personales.",
    "El interés compuesto es la octava maravilla del mundo. Quien lo entiende, lo gana; quien no, lo paga.",
    "Evita las deudas de consumo, son el mayor obstáculo para tu libertad financiera.",
    "Tu mayor activo es tu capacidad de generar ingresos.",
    "Comprar cosas que no necesitas para impresionar a gente que no te importa es un mal negocio.",
    "Planifica para el futuro, porque es donde vas a pasar el resto de tu vida."
];

/**
 * Generate a daily financial insight using Gemini AI, avoiding repeated topics
 * @param {Array<string>} history - Array of previously generated insights/topics to avoid
 * @returns {Promise<string>} - The generated insight
 */
export async function generateDailyInsight(history = [], premium = false) {
    if (!premium) return FALLBACK_INSIGHTS[new Date().getDate() % FALLBACK_INSIGHTS.length];
    try {


        const historyText = history.length > 0
            ? `Para evitar repetir temas, NO hables de nada relacionado con estos temas pasados:\n${history.map(h => `- ${h}`).join('\n')}`
            : '';

        const prompt = `Eres un asesor financiero experto. Dame un consejo de finanzas personales corto, inspirador y muy práctico (máximo 3 líneas).
${historyText}

Responde ÚNICAMENTE con el texto del consejo, sin comillas, sin formato markdown y directo al grano.`;

        const contents = [{ parts: [{ text: prompt }] }];
        let text = (await fetchWithRetry(contents, { component: 'DailyInsightAI' })).trim();

        // Remove markdown or quotes if Gemini adds them anyway
        text = text.replace(/^["']|["']$/g, '').replace(/^```[\s\S]*?```$/m, '').trim();

        if (!text) throw new Error('Empty response from Gemini');
        return text;
    } catch (error) {
        console.warn('Error generating daily insight from Gemini, using fallback:', error.message);
        // Fallback to a random static insight
        const randomIndex = Math.floor(Math.random() * FALLBACK_INSIGHTS.length);
        return FALLBACK_INSIGHTS[randomIndex];
    }
}
