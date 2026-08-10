import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Lets the shell header re-run whichever page is currently mounted, so a stale
 * screen can be re-fetched without a browser reload.
 *
 * A page calls useRegisterRefresh(load, [deps]) to hand its loader to the
 * provider; the header calls usePageRefresh() to drive it. Many loaders can be
 * registered at once — a page, its active tab and any self-fetching child each
 * own an entry — and refresh() runs all of them.
 *
 * This is a deliberate copy of the super-admin app's PageRefresh — the two
 * frontends are separate builds and cannot import across each other, so the
 * contract (the three exports below) is duplicated rather than shared.
 */

// Split in two so a page's registration effect never re-runs just because
// refreshing/lastRefreshedAt changed — the registry value is created once.
const RefreshStateContext = createContext(null);
const RefreshRegistryContext = createContext(null);

// Identifies the component instance that owns a loader. A component
// re-registering on a deps change keeps its id; every new instance gets a fresh
// one, which is what makes concurrent registrations from a page and its
// children collide-free.
let registrationSeq = 0;

const NO_PROVIDER = { refresh: () => {}, refreshing: false, lastRefreshedAt: null, canRefresh: false };

// Calling the loader inside the mapper would abort the whole batch if it threw
// synchronously (a non-async loader), and allSettled only rescues rejections —
// so normalise a synchronous throw into a rejected promise first.
const startLoader = (loadFn) => {
  try {
    return Promise.resolve(loadFn());
  } catch (err) {
    return Promise.reject(err);
  }
};

export const PageRefreshProvider = ({ children }) => {
  // id -> loadFn. A single slot could only ever refresh whichever registrant
  // happened to win, leaving the tab or widget the user is looking at stale.
  const loadersRef = useRef(new Map());
  // Mirrors `refreshing` because two clicks in the same tick both read the
  // pre-update state value; only the ref is current enough to reject the second.
  const runningRef = useRef(false);

  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);
  const [canRefresh, setCanRefresh] = useState(false);

  const register = useCallback((id, loadFn) => {
    const loaders = loadersRef.current;
    const wasEmpty = loaders.size === 0;
    loaders.set(id, loadFn);
    setCanRefresh(true);
    // Stamp only on the empty -> non-empty edge: that edge is a new screen
    // arriving with data it just fetched on mount. Extra registrants on the
    // same screen must not restamp, or a page with three of them would look
    // like it refreshed three times.
    if (wasEmpty) setLastRefreshedAt(Date.now());
  }, []);

  const unregister = useCallback((id) => {
    const loaders = loadersRef.current;
    // Keyed delete is self-scoping: a late cleanup can only ever drop its own
    // entry, never an incoming page's, so no ownership guard is needed.
    if (!loaders.delete(id)) return;
    if (loaders.size === 0) {
      setCanRefresh(false);
      setLastRefreshedAt(null);
    }
  }, []);

  const refresh = useCallback(async () => {
    const loaders = loadersRef.current;
    if (loaders.size === 0 || runningRef.current) return;
    runningRef.current = true;
    setRefreshing(true);
    try {
      // Array.from snapshots the loaders and starts them all before the first
      // await, so they run concurrently even if one unmounts mid-flight.
      const results = await Promise.allSettled(Array.from(loaders.values(), startLoader));
      results.forEach((result) => {
        // A failing loader must not break the shell or the other loaders —
        // pages surface their own errors.
        if (result.status === 'rejected') console.error('Page refresh failed', result.reason);
      });
    } catch (err) {
      // allSettled cannot reject; this is the last line of defence so the
      // header's click handler never sees a rejected promise.
      console.error('Page refresh failed', err);
    } finally {
      runningRef.current = false;
      setRefreshing(false);
      setLastRefreshedAt(Date.now());
    }
  }, []);

  const state = useMemo(
    () => ({ refresh, refreshing, lastRefreshedAt, canRefresh }),
    [refresh, refreshing, lastRefreshedAt, canRefresh]
  );
  const registry = useMemo(() => ({ register, unregister }), [register, unregister]);

  return (
    <RefreshRegistryContext.Provider value={registry}>
      <RefreshStateContext.Provider value={state}>
        {children}
      </RefreshStateContext.Provider>
    </RefreshRegistryContext.Provider>
  );
};

export const usePageRefresh = () => useContext(RefreshStateContext) || NO_PROVIDER;

/**
 * Registers this component's async loader with the shell. `deps` follows the
 * useCallback contract: values the loader closes over must be listed, or the
 * header will keep calling the first render's closure.
 *
 * Safe to call from a page and from its children at the same time — each call
 * site gets its own id and all of them run on refresh.
 */
export const useRegisterRefresh = (loadFn, deps = []) => {
  const registry = useContext(RefreshRegistryContext);
  const idRef = useRef(null);
  if (idRef.current === null) idRef.current = ++registrationSeq;

  // Registering and un-registering are deliberately separate effects. Sharing
  // one would make a deps change run the cleanup first, momentarily emptying
  // the map — which reads as "a new screen arrived" and restamps. Registering
  // on its own just overwrites the entry: same id, same size, no stamp.
  //
  // loadFn is intentionally out of the dependency list: an inline arrow would
  // otherwise re-register on every render.
  useEffect(() => {
    if (registry) registry.register(idRef.current, loadFn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registry, ...deps]);

  // registry is referentially stable, so this cleanup runs on unmount only.
  useEffect(() => {
    if (!registry) return undefined;
    const id = idRef.current;
    return () => registry.unregister(id);
  }, [registry]);
};
