import { indexDocuments, searchIndex, type SearchInputDocuments } from './global-search';

let index: ReturnType<typeof indexDocuments> = [];
self.onmessage = ({ data }: MessageEvent<
  { documents: SearchInputDocuments } | { id: number; query: string; matchAll: boolean }
>) => {
  if ('documents' in data) {
    index = indexDocuments(data.documents);
    return;
  }
  self.postMessage({ id: data.id, response: searchIndex(index, data.query, data.matchAll) });
};
