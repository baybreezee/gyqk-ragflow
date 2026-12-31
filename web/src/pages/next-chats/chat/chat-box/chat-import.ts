import { IngestionTaskStatus as Status } from '@/constants/knowledge';
import type { IDocumentInfo } from '@/interfaces/database/document';
import {
  listDocument,
  updateDocumentsMetadata,
} from '@/services/knowledge-service';
import type { FileWithPath } from 'file-selector';
import { xxhash128 } from 'hash-wasm';

const formats = new Set(
  'pdf md markdown mdx txt doc docx xls xlsx csv ppt pptx htm html jpg jpeg png gif eml msg py js java c cpp h php go ts sh cs kt sql'.split(
    ' ',
  ),
);
export type Source = {
  file: File;
  path: string;
  ext: string;
  hash: string;
  skip?: 'unsupported' | 'invalid' | 'tooLarge' | 'unreadable';
};
export type Entry = {
  source: Source;
  paths: string[];
  doc?: IDocumentInfo;
  error?:
    | 'uploadFailed'
    | 'startFailed'
    | 'metadataFailed'
    | 'checkFailed'
    | 'failed'
    | 'empty';
  started?: number;
};

function read(file: File) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(file);
  });
}

// Same XXH3-128 representation as document.content_hash. Read one file at a
// time so previewing a directory doesn't buffer its entire contents.
export async function inspectFiles(files: FileWithPath[]) {
  const sources: Source[] = [];
  for (const file of files) {
    const path = (file.webkitRelativePath || file.relativePath || file.name)
      .replace(/^\.\//, '')
      .replace(/^\/+/, '');
    if (
      path
        .split('/')
        .some((part) => part.startsWith('.') || part === '__MACOSX')
    )
      continue;
    const ext = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase() || '—';
    const source: Source = { file, path, ext, hash: '' };
    sources.push(source);
    if (!formats.has(ext)) source.skip = 'unsupported';
    else if (!file.size || Array.from(file.name).length > 255)
      source.skip = 'invalid';
    else if (file.size > 128 * 1024 * 1024) source.skip = 'tooLarge';
    else {
      try {
        const bytes = await read(file);
        if (
          ext === 'pdf' &&
          !String.fromCharCode(...bytes.subarray(0, 1024)).includes('%PDF-')
        )
          source.skip = 'invalid';
        else source.hash = await xxhash128(bytes);
      } catch {
        source.skip = 'unreadable';
      }
    }
  }
  return sources;
}

export function ready(doc?: IDocumentInfo) {
  return doc?.ingestion_status === Status.COMPLETED && doc.chunk_count > 0;
}
function running(doc?: IDocumentInfo) {
  return (
    !!doc?.ingestion_status &&
    [
      Status.CREATED,
      Status.SCHEDULED,
      Status.RUNNING,
      Status.STOPPING,
    ].includes(doc.ingestion_status)
  );
}
function rank(doc?: IDocumentInfo) {
  return ready(doc) ? 3 : running(doc) ? 2 : doc ? 1 : 0;
}
export function groupFiles(
  sources: Source[],
  existing: Map<string, IDocumentInfo>,
) {
  const groups = new Map<string, Entry>();
  for (const source of sources) {
    if (source.skip) continue;
    const match = groups.get(source.hash);
    if (match) match.paths.push(source.path);
    else
      groups.set(source.hash, {
        source,
        paths: [source.path],
        doc: existing.get(source.hash),
      });
  }
  return Array.from(groups.values());
}

async function lookup(dataset: string, keys: string[], byId = false) {
  const found = new Map<string, IDocumentInfo>();
  for (let start = 0; start < keys.length; start += 50) {
    const batch = keys.slice(start, start + 50);
    let seen = 0;
    for (let page = 1; ; page++) {
      const { data } = await listDocument(
        { id: dataset, page, page_size: 100 },
        byId ? { ids: batch } : { content_hash: batch },
      );
      if (data?.code !== 0 || !Array.isArray(data.data?.docs))
        throw Error('Document lookup failed');
      const docs: IDocumentInfo[] = data.data.docs;
      for (const doc of docs) {
        const key = byId ? doc.id : doc.content_hash;
        if (
          !doc.id ||
          doc.dataset_id !== dataset ||
          !key ||
          !batch.includes(key)
        )
          throw Error('Unexpected document');
        if (rank(doc) > rank(found.get(key))) found.set(key, doc);
      }
      seen += docs.length;
      if (!docs.length || !(seen < data.data.total)) break;
    }
  }
  return found;
}

export async function previewFiles(dataset: string, files: FileWithPath[]) {
  const sources = await inspectFiles(files);
  const hashes = Array.from(
    new Set(sources.filter((s) => !s.skip).map((s) => s.hash)),
  );
  return { sources, existing: await lookup(dataset, hashes) };
}

type Actions = {
  isolate: boolean;
  upload: (files: File[]) => Promise<{ data?: IDocumentInfo[]; code: number }>;
  run: (args: { documentIds: string[]; run: number }) => Promise<unknown>;
};

async function recordSources(dataset: string, batch: string, entry: Entry) {
  if (!entry.doc?.id) throw Error('Missing document');
  const { data } = await updateDocumentsMetadata({
    dataset_id: dataset,
    selector: { document_ids: [entry.doc.id] },
    updates: [
      { key: 'source_path', value: entry.paths },
      {
        key: 'source_filename',
        value: Array.from(
          new Set(entry.paths.map((path) => path.split('/').pop())),
        ),
      },
      { key: 'import_batch', value: [batch] },
    ],
  });
  if (data?.code !== 0 || data.data?.matched_docs !== 1)
    throw Error('Metadata unavailable');
}

// Recheck the library at confirmation and on retry. A request may have
// succeeded even if its response never reached the browser.
export async function submitBatch(
  dataset: string,
  batch: string,
  items: Entry[],
  actions: Actions,
  update: (items: Entry[]) => void,
) {
  const waiting = items.map(
    ({ source, paths }) => ({ source, paths }) as Entry,
  );
  while (waiting.length) {
    const group: Entry[] = [];
    let size = 0;
    while (
      waiting.length &&
      group.length < (actions.isolate ? 1 : 20) &&
      (group.length === 0 ||
        size + waiting[0].source.file.size <= 32 * 1024 * 1024)
    ) {
      const next = waiting.shift()!;
      group.push(next);
      size += next.source.file.size;
    }
    try {
      const existing = await lookup(
        dataset,
        group.map((item) => item.source.hash),
      );
      for (const item of group) item.doc = existing.get(item.source.hash);
    } catch {
      for (const item of group) item.error = 'checkFailed';
      update(group);
      continue;
    }
    const fresh = group.filter((item) => !item.doc);
    if (fresh.length) {
      try {
        const result = await actions.upload(
          fresh.map((item) => item.source.file),
        );
        if (result?.code === 0 || result?.code === 500) {
          for (const item of fresh) {
            item.doc = result.data?.find(
              (d) =>
                d.id &&
                d.dataset_id === dataset &&
                d.content_hash === item.source.hash,
            );
          }
        }
      } catch {
        /* Mark missing responses below, including partial uploads. */
      }
      for (const item of fresh) if (!item.doc) item.error = 'uploadFailed';
    }
    // Keep metadata updates bounded. Each document can have multiple paths.
    for (let i = 0; i < group.length; i += 3) {
      await Promise.all(
        group.slice(i, i + 3).map(async (item) => {
          if (!item.doc) return;
          try {
            await recordSources(dataset, batch, item);
          } catch {
            item.error = 'metadataFailed';
          }
        }),
      );
    }
    const start = group.filter(
      (item) =>
        item.doc && !item.error && !ready(item.doc) && !running(item.doc),
    );
    if (start.length) {
      try {
        const code = await actions.run({
          documentIds: start.map((item) => item.doc!.id),
          run: 1,
        });
        if (code !== 0) throw Error('Start failed');
      } catch {
        for (const item of start) item.error = 'startFailed';
      }
    }
    for (const item of group)
      if (!item.error && !ready(item.doc)) item.started = Date.now();
    update(group);
  }
}

export async function checkProgress(dataset: string, items: Entry[]) {
  const docs = await lookup(
    dataset,
    items.map((item) => item.doc!.id),
    true,
  );
  return items.map((item): Entry => {
    const doc = docs.get(item.doc!.id);
    if (!doc || doc.content_hash !== item.source.hash)
      return { ...item, error: 'checkFailed' };
    if (ready(doc) || running(doc)) return { ...item, doc };
    const status = doc.ingestion_status;
    if (status === Status.COMPLETED) return { ...item, doc, error: 'empty' };
    if (status === Status.STOPPED || status === Status.FAILED)
      return { ...item, doc, error: 'failed' };
    if (Date.now() - (item.started || 0) > 60000)
      return { ...item, doc, error: 'startFailed' };
    return { ...item, doc };
  });
}
