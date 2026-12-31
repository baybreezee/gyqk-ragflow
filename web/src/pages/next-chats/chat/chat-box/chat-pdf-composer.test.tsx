import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  act,
} from '@testing-library/react';
import { ChatPdfComposer } from './chat-pdf-composer';

const mockMetadata = jest.fn();
const hash = 'a52a8823719cf73ada827fd9994fcb61';
const mockUpload = jest.fn();
const mockRun = jest.fn();
const mockExisting = jest.fn();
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
  updateDocumentsMetadata: (...args: unknown[]) => mockMetadata(...args),
  listDocument: (
    params: unknown,
    body: { ids?: string[]; content_hash?: string[] },
  ) => (body.ids ? mockList(params, body) : mockExisting(body.content_hash)),
}));

function response(status: string, count = 12) {
  return {
    data: {
      code: 0,
      data: {
        docs: [
          {
            id: 'paper',
            content_hash: hash,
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
  const pick = async () => {
    fireEvent.change(screen.getByLabelText('pdfChat.add'), {
      target: { files: [file] },
    });
    fireEvent.click(await screen.findByText('pdfChat.confirm'));
  };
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
  mockExisting.mockResolvedValue({ data: { code: 0, data: { docs: [] } } });
  mockMetadata.mockResolvedValue({
    data: { code: 0, data: { matched_docs: 1 } },
  });
  mockUpload.mockResolvedValue({
    code: 0,
    data: [
      { id: 'paper', dataset_id: 'kb', content_hash: hash, name: 'paper.pdf' },
    ],
  });
  mockRun.mockResolvedValue(0);
  mockList.mockResolvedValue(response('RUNNING'));
});
test('single PDF uses the bound dataset once and defers the scoped question', async () => {
  const { pick, send, finish } = setup();
  await pick();
  send();
  await waitFor(() =>
    expect(mockList).toHaveBeenCalledWith(
      { id: 'kb', page: 1, page_size: 100 },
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
  await pick();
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
  fireEvent.click(await screen.findByText('pdfChat.confirm'));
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
  await pick();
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
  await pick();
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
  await pick();
  send();
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('uploadFailed'),
  );
  expect(mockRun).not.toHaveBeenCalled();
  expect(mockSend).not.toHaveBeenCalled();
});

function localFile(content: string, path: string) {
  const doc = new File([content], path.split('/').pop()!);
  Object.defineProperty(doc, 'webkitRelativePath', { value: path });
  return doc;
}
const note = localFile('abc', 'topic/notes/note.md');
const secondHash = '06b05ab6733a618578af5f94892f3950';
const paper = response('COMPLETED').data.data.docs[0];
const savedNote = { ...paper, id: 'note', content_hash: secondHash };
function docs(...records: (typeof paper)[]) {
  return { data: { code: 0, data: { docs: records, total: records.length } } };
}
async function folder(files: File[]) {
  fireEvent.change(screen.getByLabelText('pdfChat.folder'), {
    target: { files },
  });
  return await screen.findByText('pdfChat.confirm');
}
test('folder preview excludes invalid and hidden files and preserves all duplicate paths', async () => {
  const { send } = setup();
  mockExisting.mockResolvedValue(
    docs({ ...paper, id: 'unparsed', ingestion_status: 'UNSTART' }, paper),
  );
  mockUpload.mockResolvedValue({
    code: 0,
    data: [{ ...savedNote, ingestion_status: 'UNSTART', chunk_count: 0 }],
  });
  mockList.mockResolvedValue(docs(savedNote));
  const confirm = await folder([
    file,
    note,
    localFile('abc', 'topic/books/second.md'),
    localFile('x', 'topic/bad.pdf'),
    localFile('a', 'topic/.hidden.md'),
    localFile('[]', 'topic/list.json'),
  ]);
  expect(screen.queryByText(/hidden.md/)).toBeNull();
  expect(screen.getByText('pdfChat.invalid')).toBeTruthy();
  expect(screen.getByText('pdfChat.unsupported')).toBeTruthy();
  expect(screen.getByText('pdfChat.duplicate')).toBeTruthy();
  expect(mockUpload).not.toHaveBeenCalled();
  expect(mockMetadata).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  send();
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  expect(mockUpload).toHaveBeenCalledWith('kb', [note]);
  expect(mockRun).toHaveBeenCalledWith({ documentIds: ['note'], run: 1 });
  expect(mockMetadata).toHaveBeenCalledWith(
    expect.objectContaining({
      selector: { document_ids: ['note'] },
      updates: expect.arrayContaining([
        {
          key: 'source_path',
          value: ['topic/notes/note.md', 'topic/books/second.md'],
        },
      ]),
    }),
  );
  expect(mockSend.mock.calls[0][0].focusDocumentId).toEqual(['paper', 'note']);
});
test('partial success waits for explicit opt-in and then limits scope to successful documents', async () => {
  const { send } = setup();
  mockUpload.mockResolvedValue({
    code: 500,
    data: [{ ...savedNote, ingestion_status: 'UNSTART', chunk_count: 0 }],
  });
  mockList.mockResolvedValue(docs(savedNote));
  fireEvent.click(await folder([file, note]));
  send();
  const partial = await screen.findByText('pdfChat.partial');
  expect(mockSend).not.toHaveBeenCalled();
  fireEvent.click(partial);
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  expect(mockSend.mock.calls[0][0].focusDocumentId).toEqual('note');
});
test('retry reuses the previously saved file and never restarts a successful file', async () => {
  const { send } = setup();
  mockExisting.mockResolvedValue(docs(paper));
  mockUpload.mockResolvedValue({
    code: 0,
    data: [{ ...savedNote, ingestion_status: 'UNSTART', chunk_count: 0 }],
  });
  mockList.mockResolvedValue(
    docs({ ...savedNote, ingestion_status: 'FAILED' }),
  );
  fireEvent.click(await folder([file, note]));
  send();
  const retry = await screen.findByText('pdfChat.retry');
  mockExisting.mockResolvedValue(
    docs({ ...savedNote, ingestion_status: 'FAILED' }),
  );
  mockList.mockResolvedValue(docs(savedNote));
  fireEvent.click(retry);
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(mockRun.mock.calls.map((args) => args[0].documentIds)).toEqual([
    ['note'],
    ['note'],
  ]);
  expect(mockSend.mock.calls[0][0].focusDocumentId).toEqual(['paper', 'note']);
});
test('same filename with different content remains distinct, selection can exclude a format', async () => {
  setup();
  const another = localFile('different', 'topic/other/note.md');
  const confirm = await folder([file, note, another]);
  fireEvent.click(screen.getByText(/PDF 1\/1/).querySelector('input')!);
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(mockUpload).toHaveBeenCalledWith('kb', [note, another]),
  );
});
test('metadata save failure prevents asking against an untracked import', async () => {
  const { send } = setup();
  mockMetadata.mockResolvedValue({ data: { code: 500 } });
  fireEvent.click(await folder([file]));
  send();
  await screen.findByText('pdfChat.retry');
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockRun).not.toHaveBeenCalled();
});

test('dragging a directory walks nested entries and cancel writes nothing', async () => {
  setup();
  function directory(entries: unknown[]) {
    return {
      isDirectory: true,
      createReader: () => ({
        readEntries: (resolve: (batch: unknown[]) => void) =>
          resolve(entries.splice(0, 1)),
      }),
    };
  }
  const root = directory([
    directory([
      {
        isDirectory: false,
        fullPath: '/资料/主题/甲.md',
        file: (resolve: (file: File) => void) =>
          resolve(new File(['abc'], '甲.md')),
      },
    ]),
  ]);
  fireEvent.drop(screen.getByTestId('chat-textarea'), {
    dataTransfer: {
      files: [],
      types: ['Files'],
      items: [{ kind: 'file', webkitGetAsEntry: () => root }],
    },
  });
  expect(await screen.findByText('资料/主题/甲.md')).toBeTruthy();
  fireEvent.click(screen.getByText('common.cancel'));
  expect(mockUpload).not.toHaveBeenCalled();
  expect(mockMetadata).not.toHaveBeenCalled();
});
test('a batch of 21 unique files never submits more than 20 together', async () => {
  setup();
  const files = Array.from({ length: 21 }, (_, i) =>
    localFile('text-' + i, 'topic/' + i + '.txt'),
  );
  mockUpload.mockResolvedValue({ code: 500, data: [] });
  fireEvent.click(await folder(files));
  await screen.findByText('pdfChat.retry');
  expect(mockUpload.mock.calls.map((call) => call[1].length)).toEqual([20, 1]);
});
test('a document already being parsed is monitored without restarting', async () => {
  const { send } = setup();
  mockExisting.mockResolvedValue(
    docs({ ...paper, ingestion_status: 'RUNNING' }),
  );
  mockList.mockResolvedValue(docs(paper));
  fireEvent.click(await folder([file]));
  send();
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  expect(mockRun).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});
