import { fireEvent, render, screen } from '@testing-library/react';
import { ReferenceImageList } from '../reference-image-list';

jest.mock('@/components/file-icon', () => () => null);
jest.mock('@/components/image', () => ({
  __esModule: true,
  useDocumentImageUrl: () => '',
  default: ({ id, label }: { id: string; label: string }) => (
    <span data-testid={id}>{label}</span>
  ),
}));
jest.mock(
  '@/components/pdf-drawer',
  () =>
    ({ chunk }: { chunk: { positions: number[][] } }) => (
      <div>PDF page {chunk.positions[0][0]}</div>
    ),
);
jest.mock('@/components/ui/carousel', () => {
  const Wrap = ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  );
  return {
    Carousel: Wrap,
    CarouselContent: Wrap,
    CarouselItem: Wrap,
    CarouselPrevious: () => null,
    CarouselNext: () => null,
  };
});

it('opens the original table page from the linked note card', () => {
  const chunk = {
    document_name: 'paper.pdf',
    document_id: 'doc',
    image_id: 'fig',
    id: 'figure',
    positions: [[39, 1, 2, 3, 4]],
    content: null,
    dataset_id: 'dataset',
    similarity: 0,
    vector_similarity: 0,
    term_similarity: 0,
  };
  const note = {
    ...chunk,
    id: 'note',
    image_id: 'table',
    positions: [[41, 1, 2, 3, 4]],
  };
  render(
    <ReferenceImageList
      messageContent="Figure [ID:0] Table [ID:1]"
      referenceChunks={[chunk, note]}
    />,
  );
  expect(screen.getByTestId('fig').textContent).toBe('[1]');
  expect(screen.getByTestId('table').textContent).toBe('[2]');
  fireEvent.click(screen.getByText('p. 41'));
  expect(screen.getByText('PDF page 41')).toBeTruthy();
});
