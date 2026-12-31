import type { IReferenceChunk } from '@/interfaces/database/chat';
import { pdfPage, referenceImages } from '../reference-images';

const figure = {
  id: '17b80221b34ffcfe',
  document_id: 'doc',
  document_name: 'a.pdf',
  image_id: 'fig',
  positions: [[39, 1, 2, 3, 4]],
} as IReferenceChunk;
const note = {
  ...figure,
  id: 'fdb88b4ff6f44f1c',
  image_id: 'table',
  positions: [
    [41, 1, 2, 3, 4],
    [41, 5, 6, 7, 8],
  ],
};
const table = { ...note, id: '9b4276a7c5301525' };

it('shows the cited figure and linked table at their own pages', () => {
  const cards = referenceImages(
    [figure, note],
    'Figure 1 [ID:0] Table 1 [ID:1]',
  );
  expect(cards.map((c) => [c.numbers, pdfPage(c.chunk)])).toEqual([
    [[1], 39],
    [[2], 41],
  ]);
});
it('keeps both citation numbers on one table and skips missing images', () => {
  expect(
    referenceImages(
      [note, table, { ...figure, image_id: '' }],
      '[ID:0] [ID:1] [ID:2] [ID:0]',
    ),
  ).toEqual([{ chunk: note, numbers: [1, 2] }]);
});
it('resolves raw handles, respects document boundaries and hides uncertain pages', () => {
  const second = { ...note, document_id: 'other', positions: [[40], [41]] };
  const cards = referenceImages(
    [second, table],
    '[ID:9b4276a7c5301525] [ID:fdb88b4ff6f44f1c]',
  );
  expect(cards.map((c) => pdfPage(c.chunk))).toEqual([41, undefined]);
});

it('labels consecutive page spans once and rejects gaps and incomplete boxes', () => {
  const a = [41, 0, 10, 20, 30];
  const b = [42, 0, 10, 20, 30];
  expect(pdfPage({ ...note, positions: [b, a, b] })).toBe('41–42');
  expect(
    pdfPage({ ...note, positions: [a, [43, 0, 10, 20, 30]] }),
  ).toBeUndefined();
  expect(pdfPage({ ...note, positions: [a, [42]] })).toBeUndefined();
});
