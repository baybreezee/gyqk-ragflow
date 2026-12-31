import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  act,
} from '@testing-library/react';
import { ChatPdfComposer } from './chat-pdf-composer';

const mockUpload = jest.fn();
const mockRun = jest.fn();
const mockList = jest.fn();
const mockSend = jest.fn();
const mockActive = jest.fn();
const file = new File(['%PDF-1.7'], 'paper.pdf', { type: 'application/pdf' });

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('@/hooks/use-thinking-level', () => ({
  ThinkingMode: { Naive: '0', Agentic: '5' },
  useThinkingLevel: () => '0',
}));
jest.mock('@/components/ui/audio-button', () => ({ AudioButton: () => null }));
jest.mock('@/hooks/use-document-request', () => ({
  useUploadDocument: (dataset: string) => ({
    uploadDocument: (files: File[]) => mockUpload(dataset, files),
  }),
  useRunDocument: () => ({ runDocumentByIds: mockRun }),
}));
jest.mock('@/services/knowledge-service', () => ({
  listDocument: (...args: unknown[]) => mockList(...args),
}));

function response(status: string, count = 12) {
  return {
    data: {
      code: 0,
      data: {
        docs: [
          {
            id: 'paper',
            dataset_id: 'kb',
            ingestion_status: status,
            chunk_count: count,
          },
        ],
      },
    },
  };
}

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function chat(session: string) {
    return (
      <QueryClientProvider client={client}>
        <ChatPdfComposer
          datasetId="kb"
          datasetName="Research"
          onPdfActive={mockActive}
          hasAttachments={false}
          conversationId={session}
          disabled={false}
          value="Read Table 1"
          sendDisabled={false}
          sendLoading={false}
          onPressEnter={mockSend}
          onInputChange={jest.fn()}
        />
      </QueryClientProvider>
    );
  }
  const view = render(chat('initial'));
  const pick = () =>
    fireEvent.change(screen.getByLabelText('pdfChat.add'), {
      target: { files: [file] },
    });
  const send = () => fireEvent.click(screen.getByTestId('chat-detail-send'));
  const finish = async (state = 'COMPLETED', count = 12) => {
    mockList.mockResolvedValue(response(state, count));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['chat-pdf-progress'] });
    });
  };
  return {
    pick,
    send,
    finish,
    switchSession: () => view.rerender(chat('other')),
  };
}
beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  jest.resetAllMocks();
  mockUpload.mockResolvedValue({
    code: 0,
    data: [{ id: 'paper', name: 'paper.pdf' }],
  });
  mockRun.mockResolvedValue(0);
  mockList.mockResolvedValue(response('RUNNING'));
});
test('single PDF uses the bound dataset once and defers the scoped question', async () => {
  const { pick, send, finish } = setup();
  pick();
  send();
  await waitFor(() =>
    expect(mockList).toHaveBeenCalledWith(
      { id: 'kb', page: 1, page_size: 1 },
      { ids: ['paper'] },
    ),
  );
  expect(mockUpload).toHaveBeenCalledWith('kb', [file]);
  expect(mockRun).toHaveBeenCalledWith({ documentIds: ['paper'], run: 1 });
  expect(mockSend).not.toHaveBeenCalled();
  await finish();
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  expect(mockSend).toHaveBeenCalledWith(
    expect.objectContaining({
      focusDocumentId: 'paper',
      enableThinking: '5',
      enableInternet: false,
    }),
  );
  await finish();
  expect(mockSend).toHaveBeenCalledTimes(1);
});
test.each([
  ['FAILED', 0],
  ['STOPPED', 0],
  ['COMPLETED', 0],
])('never sends on %s with %s chunks', async (state, count) => {
  const { pick, send, finish } = setup();
  pick();
  send();
  await waitFor(() => expect(mockList).toHaveBeenCalled());
  await finish(String(state), Number(count));
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toMatch(/failed|empty/),
  );
  expect(mockSend).not.toHaveBeenCalled();
});
test('drag, cancel waiting and switch to the whole dataset', async () => {
  const { send, finish } = setup();
  fireEvent.drop(screen.getByTestId('chat-textarea'), {
    dataTransfer: { files: [file] },
  });
  send();
  fireEvent.click(screen.getByText('pdfChat.cancel'));
  await waitFor(() => expect(mockList).toHaveBeenCalled());
  await finish();
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('ready'),
  );
  expect(mockSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/pdfChat.only/));
  send();
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend.mock.calls[0][0].focusDocumentId).toBeUndefined();
});
test('switching sessions never submits the pending question', async () => {
  const { pick, send, switchSession, finish } = setup();
  pick();
  send();
  await waitFor(() => expect(mockList).toHaveBeenCalled());
  switchSession();
  await finish();
  expect(screen.queryByTestId('chat-pdf')).toBeNull();
  expect(mockSend).not.toHaveBeenCalled();
});
test('ordinary questions are unchanged and do not ingest files', () => {
  const { send } = setup();
  send();
  expect(mockSend).toHaveBeenCalledWith({
    enableThinking: '0',
    enableInternet: false,
  });
  expect(mockUpload).not.toHaveBeenCalled();
});

test('new session ID keeps the PDF selected on follow-up questions', async () => {
  const { pick, send, switchSession } = setup();
  mockList.mockResolvedValue(response('COMPLETED'));
  pick();
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('ready'),
  );
  send();
  act(() => mockSend.mock.calls[0][0].onSessionReady('other'));
  switchSession();
  expect(screen.getByTestId('chat-pdf')).toBeTruthy();
  send();
  expect(mockSend.mock.calls[1][0].focusDocumentId).toBe('paper');
});
test('an upload without a usable document never starts parsing or asks the question', async () => {
  mockUpload.mockResolvedValue({ code: 500, data: [] });
  const { pick, send } = setup();
  pick();
  send();
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('uploadFailed'),
  );
  expect(mockRun).not.toHaveBeenCalled();
  expect(mockSend).not.toHaveBeenCalled();
});
