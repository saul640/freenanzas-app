import { useEffect, useState, useCallback, useRef } from 'react'
import { subscribeTransactions } from '../lib/firestore'

const PAGE_SIZE = 20
const EMPTY = { ownerId: null, transactions: [], loading: false, loadingMore: false, error: null, hasMore: false, complete: false, fromCache: true }

// One realtime window owns every visible row. Expanding the window re-queries
// that whole window, so updates/deletions cannot leave stale appended pages.
export const useTransactions = (userId, { all = false } = {}) => {
  const [state, setState] = useState(EMPTY)
  const [window, setWindow] = useState({ ownerId: null, size: PAGE_SIZE })
  const [refreshVersion, setRefreshVersion] = useState(0)
  const generationRef = useRef(0)
  const activeSessionRef = useRef(null)
  const requestPendingRef = useRef(false)
  const historyRef = useRef({ ownerId: null, rows: [] })
  const windowSize = window.ownerId === userId ? window.size : PAGE_SIZE

  useEffect(() => {
    const generation = ++generationRef.current
    const session = { userId, generation, active: true }
    activeSessionRef.current = session
    requestPendingRef.current = false
    if (historyRef.current.ownerId !== userId) historyRef.current = { ownerId: userId, rows: [] }
    const isCurrent = () => session.active && activeSessionRef.current === session && generationRef.current === generation

    let received = false
    // Reset ownership for this subscription; the return value also hides rows whose owner
    // differs from this render's UID, before effect cleanup can run.
    Promise.resolve().then(() => {
      if (!isCurrent() || received) return
      setState(previous => ({
      ...EMPTY,
      ownerId: userId || null,
      transactions: previous.ownerId === userId ? previous.transactions : [],
      loading: Boolean(userId) && previous.ownerId !== userId,
      loadingMore: Boolean(userId) && previous.ownerId === userId,
      }))
    })

    if (!userId) return () => { session.active = false }
    const unsubscribe = subscribeTransactions(
      userId,
      (data, _lastVisible, isLastPage, metadata = { fromCache: false, hasPendingWrites: false }) => {
        if (!isCurrent() || session.expanding) return
        received = true
        const rows = [...new Map(data.map(tx => [tx.id, tx])).values()]
        const previousRows = historyRef.current.rows
        const previousIds = new Set(previousRows.map(tx => tx.id))
        const currentIds = new Set(rows.map(tx => tx.id))
        const firstKnownIndex = rows.findIndex(tx => previousIds.has(tx.id))
        const insertedAhead = firstKnownIndex > 0 ? firstKnownIndex : 0
        const displaced = previousRows.some(tx => !currentIds.has(tx.id))
        // A new head row must not evict a previously loaded tail row merely
        // because the query limit stayed constant. Grow the live window and
        // reconcile the entire new range (including real deletions).
        const expandingForInsert = !all && rows.length === windowSize && insertedAhead > 0 && displaced
        const visibleRows = expandingForInsert ? [...rows, ...previousRows.filter(tx => !currentIds.has(tx.id))] : rows
        historyRef.current = { ownerId: userId, rows: visibleRows }
        requestPendingRef.current = expandingForInsert
        if (expandingForInsert) {
          session.expanding = true
          setWindow({ ownerId: userId, size: windowSize + insertedAhead })
        }
        setState(previous => isCurrent() ? {
          ...previous,
          ownerId: userId,
          transactions: visibleRows,
          loading: false,
          loadingMore: expandingForInsert,
          error: null,
          hasMore: !all && (expandingForInsert || !isLastPage),
          complete: !expandingForInsert && (all || isLastPage) && !metadata.fromCache && !metadata.hasPendingWrites,
          fromCache: Boolean(metadata.fromCache),
        } : previous)
      },
      error => {
        if (!isCurrent() || session.expanding) return
        received = true
        requestPendingRef.current = false
        setState(previous => isCurrent() ? { ...previous, ownerId: userId, error, loading: false, loadingMore: false, complete: false } : previous)
      },
      all ? null : windowSize,
    )

    return () => {
      session.active = false
      if (activeSessionRef.current === session) {
        activeSessionRef.current = null
        requestPendingRef.current = false
      }
      unsubscribe?.()
    }
  }, [userId, all, windowSize, refreshVersion])

  const loadMore = useCallback(() => {
    const session = activeSessionRef.current
    if (!userId || session?.userId !== userId || !session.active || all || state.ownerId !== userId || state.loading || state.loadingMore || !state.hasMore || requestPendingRef.current) return
    requestPendingRef.current = true
    session.expanding = true
    setWindow({ ownerId: userId, size: windowSize + PAGE_SIZE })
  }, [userId, all, state.ownerId, state.loading, state.loadingMore, state.hasMore, windowSize])

  const refresh = useCallback(() => {
    if (activeSessionRef.current?.userId !== userId) return
    setRefreshVersion(value => value + 1)
  }, [userId])

  const visible = state.ownerId === userId ? state : { ...EMPTY, loading: Boolean(userId) }
  return { ...visible, loadMore, refresh }
}
