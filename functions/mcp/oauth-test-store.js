// Serialized transactional test double, shared only by OAuth unit/HTTP tests.
export function addAtomic(store, records) {
  let queue = Promise.resolve();
  store.atomic = fn => {
    const work = queue.then(async () => {
      const snapshot = new Map([...records].map(([key,value])=>[key,structuredClone(value)]));
      const result = await fn({
        async get(kind,id) { return structuredClone(snapshot.get(`${kind}:${id}`)); },
        put(kind,id,value) { snapshot.set(`${kind}:${id}`,structuredClone(value)); },
      });
      records.clear();for(const [key,value] of snapshot)records.set(key,value);
      return result;
    });
    queue=work.catch(()=>{});return work;
  };
  return store;
}
