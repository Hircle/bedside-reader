// Books live in IndexedDB on this device. Nothing is ever uploaded.
//   books    small record per book: title, author, cover, reading position, bookmarks
//   content  the parsed text (blocks, contents list, images)
//   files    the original file, kept so PDFs can show their real pages
const NAME = 'bedside', VERSION = 1;
let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      for (const s of ['books', 'content', 'files']) req.result.createObjectStore(s, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      req.result.onclose = () => { opening = null; };
      resolve(req.result);
    };
    req.onerror = () => { opening = null; reject(req.error); };
  });
  return opening;
}

async function run(stores, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const out = work(tx);
    tx.oncomplete = () => resolve(out?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const listBooks = () => run(['books'], 'readonly', tx => tx.objectStore('books').getAll());
export const getContent = id => run(['content'], 'readonly', tx => tx.objectStore('content').get(id));
export const getFile = id => run(['files'], 'readonly', tx => tx.objectStore('files').get(id));
export const saveBook = book => run(['books'], 'readwrite', tx => tx.objectStore('books').put(book));

export const addBook = (book, content, file) => run(['books', 'content', 'files'], 'readwrite', tx => {
  tx.objectStore('books').put(book);
  tx.objectStore('content').put({ ...content, id: book.id });
  if (file) tx.objectStore('files').put({ id: book.id, buf: file });
});

export const removeBook = id => run(['books', 'content', 'files'], 'readwrite', tx => {
  for (const s of ['books', 'content', 'files']) tx.objectStore(s).delete(id);
});
