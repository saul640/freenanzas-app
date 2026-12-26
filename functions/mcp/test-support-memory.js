// Transactional in-memory test double. This does not emulate a live Firestore service.
const copy = value => value === undefined ? undefined : structuredClone(value);
export function memoryFirestore(seed = {}) {
  const records = new Map(Object.entries(seed).map(([path, value]) => [path, copy(value)]));
  let queue = Promise.resolve();
  const snapshot = (path, map = records) => ({ id: path.split('/').at(-1), exists: map.has(path), data: () => copy(map.get(path)) });
  const read = (reference, map = records) => {
    if (reference.kind === 'document') return snapshot(reference.path, map);
    let docs = [...map.keys()].filter(path => path.startsWith(`${reference.path}/`) && path.split('/').length === reference.path.split('/').length + 1).map(path => snapshot(path, map));
    for (const [field, operator, value] of reference.filters) {
      if (operator !== '==') throw new Error(`Unsupported test query: ${operator}`);
      docs = docs.filter(doc => doc.data()[field] === value);
    }
    const order = reference.order || '__name__';
    const key = doc => order === '__name__' ? doc.id : doc.data()[order];
    docs.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
    if (reference.after !== undefined) docs = docs.filter(doc => key(doc) > reference.after);
    if (reference.maximum !== undefined) docs = docs.slice(0, reference.maximum);
    return { docs, size: docs.length, empty: docs.length === 0 };
  };
  function collection(path, options = {}) {
    return { kind: 'query', path, filters: [], ...options,
      doc(id) { return document(`${path}/${id}`); },
      where(field, operator, value) { return collection(path, { ...this, filters: [...this.filters, [field, operator, value]] }); },
      orderBy(field) { return collection(path, { ...this, order: typeof field === 'string' ? field : '__name__' }); },
      startAfter(after) { return collection(path, { ...this, after }); },
      limit(maximum) { return collection(path, { ...this, maximum }); },
      async get() { return read(this); },
    };
  }
  function document(path) {
    return { kind: 'document', path, id: path.split('/').at(-1),
      collection(name) { return collection(`${path}/${name}`); }, async get() { return read(this); },
      async update(value) { if (!records.has(path)) throw new Error('Missing document'); records.set(path, { ...records.get(path), ...copy(value) }); },
    };
  }
  const db = { collection, doc: document,
    runTransaction(fn) {
      const work = queue.then(async () => {
        const staged = new Map([...records].map(([path, value]) => [path, copy(value)])); let wrote = false;
        const transaction = {
          async get(ref) { if (wrote) throw new Error('Firestore transactions require all reads before writes'); return read(ref, staged); },
          create(ref, value) { wrote = true; if (staged.has(ref.path)) throw new Error('Document already exists'); staged.set(ref.path, copy(value)); },
          set(ref, value) { wrote = true; staged.set(ref.path, copy(value)); },
          update(ref, value) { wrote = true; if (!staged.has(ref.path)) throw new Error('Missing document'); staged.set(ref.path, { ...staged.get(ref.path), ...copy(value) }); },
        };
        const result = await fn(transaction);
        records.clear(); for (const [path, value] of staged) records.set(path, value);
        return result;
      });
      queue = work.catch(() => {}); return work;
    },
  };
  return { db, records, seed(path, value) { records.set(path, copy(value)); }, read(path) { return copy(records.get(path)); }, financialRecords() { return [...records].filter(([path]) => /^transactions\/[^/]+$/.test(path)); } };
}
