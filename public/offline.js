// The offline page: where the shopping list of a household has been kept on
// this device (see public/sw.js), it links to it, so that a person who opens
// the installed app in a shop without reception gets to the list. The links
// are built from ids that pass a digits-only test and set with textContent.
const box = document.getElementById('offline-lists');

/** The ids of the households whose list page the worker holds, ascending. */
async function keptIds() {
  const ids = new Set();
  for (const name of await caches.keys()) {
    if (!name.startsWith('hushaut-')) continue;
    for (const request of await (await caches.open(name)).keys()) {
      const match = /^\/h\/([0-9]{1,15})\/list$/.exec(new URL(request.url).pathname);
      if (match) ids.add(match[1]);
    }
  }
  return [...ids].sort((a, b) => Number(a) - Number(b));
}

if (box && typeof caches !== 'undefined') {
  keptIds().then(ids => {
    for (const id of ids) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `/h/${id}/list`;
      link.textContent = (ids.length === 1 ? box.dataset.label : box.dataset.labelMany ?? '').replace('{id}', id);
      item.append(link);
      box.append(item);
    }
    box.hidden = ids.length === 0;
  }).catch(() => {});
}
