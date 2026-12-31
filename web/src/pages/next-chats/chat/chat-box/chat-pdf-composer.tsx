import {
  NextMessageInput,
  type NextMessageInputOnPressEnterParameter,
} from '@/components/message-input/next';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import {
  useUploadDocument,
  useRunDocument,
} from '@/hooks/use-document-request';
import { ThinkingMode } from '@/hooks/use-thinking-level';
import { useQuery } from '@tanstack/react-query';
import { fromEvent, type FileWithPath } from 'file-selector';
import {
  CheckCircle2,
  FilePlus2,
  FolderUp,
  LoaderCircle,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  useEffect,
  useCallback,
  useRef,
  useState,
  type ComponentProps,
  type DragEvent,
  type ChangeEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  checkProgress,
  previewFiles,
  ready,
  submitBatch,
  type Entry,
} from './chat-import';
import { ImportPreview, type Preview } from './import-preview';

type SendOptions = NextMessageInputOnPressEnterParameter & {
  focusDocumentId?: string | string[];
  onSessionReady?: (id: string) => void;
};
type Props = Omit<ComponentProps<typeof NextMessageInput>, 'onPressEnter'> & {
  datasetId: string;
  datasetName?: string;
  hasAttachments: boolean;
  onPdfActive: (active: boolean) => void;
  onPressEnter: (options: SendOptions) => void;
};
type Upload = {
  session: string;
  nextSession?: string;
  dataset: string;
  name: string;
  batch: string;
  items: Entry[];
  submitting: boolean;
  attempt: number;
  wholeLibrary?: boolean;
  pending?: { options: SendOptions; question: string };
};
function merge(entries: Entry[], changes: Entry[]) {
  const updates = new Map(changes.map((item) => [item.source.hash, item]));
  return entries.map((item) => updates.get(item.source.hash) ?? item);
}
const pendingEntry = (item: Entry) =>
  !!item.started && !item.error && !ready(item.doc);

export function ChatPdfComposer({
  datasetId,
  datasetName,
  hasAttachments,
  onPdfActive,
  onPressEnter,
  ...input
}: Props) {
  const { t } = useTranslation();
  const { conversationId, disabled, isUploading, sendLoading, value } = input;
  const [job, setJob] = useState<Upload>();
  const [dragging, setDragging] = useState(false);
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState({ conversationId, datasetId });
  if (
    scope.conversationId !== conversationId ||
    scope.datasetId !== datasetId
  ) {
    setScope({ conversationId, datasetId });
    setPreview(undefined);
    setChecking(false);
  }
  const selection = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const { uploadDocument } = useUploadDocument(datasetId);
  const { runDocumentByIds } = useRunDocument();
  const current =
    job &&
    (job.session === conversationId || job.nextSession === conversationId) &&
    job.dataset === datasetId
      ? job
      : undefined;
  const active = !!current;
  const canAdd =
    !disabled &&
    !sendLoading &&
    !hasAttachments &&
    !isUploading &&
    !active &&
    !checking &&
    !saving &&
    !!datasetId;
  const name = datasetName || t('pdfChat.library');

  useEffect(() => {
    onPdfActive(active);
    return () => onPdfActive(false);
  }, [active, onPdfActive]);
  useEffect(() => {
    const controller = new AbortController();
    selection.current = controller;
    return () => controller.abort();
  }, [conversationId, datasetId]);

  if (current?.nextSession && current.nextSession === conversationId)
    setJob({ ...current, session: conversationId, nextSession: undefined });
  if (job && !current) setJob(undefined);

  async function inspect(files: FileWithPath[] | Promise<FileWithPath[]>) {
    if (!canAdd) return;
    const key = selection.current;
    if (!key) return;
    setChecking(true);
    try {
      const result = await previewFiles(datasetId, await files);
      if (key.signal.aborted) return;
      if (!result.sources.length) toast.error(t('pdfChat.noFiles'));
      else setPreview(result);
    } catch {
      if (!key.signal.aborted) toast.error(t('pdfChat.checkFailed'));
    } finally {
      if (!key.signal.aborted) setChecking(false);
    }
  }
  function selected(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    if (files.length) void inspect(files);
  }
  function drag(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types?.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDragging(canAdd);
  }
  function leave(event: DragEvent<HTMLDivElement>) {
    if (
      !(event.relatedTarget instanceof Node) ||
      !event.currentTarget.contains(event.relatedTarget)
    )
      setDragging(false);
  }
  function drop(event: DragEvent<HTMLDivElement>) {
    setDragging(false);
    const transfer = event.dataTransfer;
    if (!transfer.files.length && !transfer.types?.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!canAdd) return;
    if (transfer.items?.length) {
      void inspect(
        fromEvent(event.nativeEvent).then((files) =>
          files.filter((f): f is FileWithPath => f instanceof File),
        ),
      );
    } else void inspect(Array.from(transfer.files));
  }

  async function start(entries: Entry[], previous?: Upload) {
    if (saving || disabled || sendLoading || (!previous && !canAdd)) return;
    setSaving(true);
    setPreview(undefined);
    const label =
      entries.length === 1
        ? entries[0].source.file.name
        : entries[0].source.path.includes('/')
          ? entries[0].source.path.split('/')[0]
          : t('pdfChat.files', { count: entries.length });
    const batch = previous?.batch ?? label + ' · ' + new Date().toISOString();
    const upload: Upload = {
      session: conversationId,
      dataset: datasetId,
      name: label,
      batch,
      ...previous,
      items: previous ? merge(previous.items, entries) : entries,
      attempt: (previous?.attempt || 0) + 1,
      submitting: true,
    };
    setJob(upload);
    const revise = (change: (job: Upload) => Upload) =>
      setJob((old) =>
        old?.batch === batch && old.attempt === upload.attempt
          ? change(old)
          : old,
      );
    try {
      await submitBatch(
        datasetId,
        batch,
        entries,
        { upload: uploadDocument, run: runDocumentByIds, isolate: !!previous },
        (changes) => {
          revise((old) => ({ ...old, items: merge(old.items, changes) }));
        },
      );
    } finally {
      revise((old) => ({ ...old, submitting: false }));
      setSaving(false);
    }
  }
  const base = current?.items ?? [];
  const status = useQuery<Entry[]>({
    queryKey: [
      'chat-pdf-progress',
      datasetId,
      current?.batch,
      current?.attempt,
    ],
    enabled: !!current && !current.submitting && base.some(pendingEntry),
    gcTime: 0,
    retry: 2,
    refetchInterval: (q) =>
      q.state.status === 'error' || !q.state.data?.some(pendingEntry)
        ? false
        : 3000,
    queryFn: async ({ client, queryKey }): Promise<Entry[]> => {
      const last = client.getQueryData<Entry[]>(queryKey) ?? base;
      return merge(
        last,
        await checkProgress(datasetId, last.filter(pendingEntry)),
      );
    },
  });
  const items = status.data ?? base;
  const failures = items.filter((item) => item.error);
  const ids = items.flatMap((item) =>
    !item.error && ready(item.doc) ? [item.doc!.id] : [],
  );
  const remaining = items.length - failures.length - ids.length;
  const done =
    !!current && !current.submitting && !remaining && !status.isError;
  const focused = active && !current.wholeLibrary;
  const pending = current?.pending;
  const blocked = focused && (status.isError || (done && failures.length > 0));
  const canSend = !focused || (done && !failures.length && ids.length > 0);
  const sendReady = useCallback(
    (options: SendOptions) => {
      if (focused && !ids.length) return;
      const onSessionReady = (session: string) =>
        setJob((old) =>
          old && old.session === conversationId
            ? {
                ...old,
                nextSession: session !== conversationId ? session : undefined,
                pending: undefined,
              }
            : old,
        );
      return onPressEnter({
        ...options,
        onSessionReady,
        ...(focused && {
          focusDocumentId: ids.length === 1 ? ids[0] : ids,
          enableThinking: ThinkingMode.Agentic,
          enableInternet: false,
        }),
      });
    },
    [conversationId, focused, ids, onPressEnter],
  );
  function submit(options: SendOptions) {
    if (!current) return onPressEnter(options);
    if (pending || blocked || disabled || sendLoading || !value.trim()) return;
    if (!canSend) {
      setJob({ ...current, pending: { options, question: value } });
      return;
    }
    return sendReady(options);
  }
  const sent = useRef<Upload['pending']>(undefined);
  const invalid = disabled || pending?.question !== value;
  if (current && pending && invalid) setJob({ ...current, pending: undefined });
  useEffect(() => {
    if (
      !pending ||
      invalid ||
      !canSend ||
      sendLoading ||
      sent.current === pending
    )
      return;
    sent.current = pending;
    void Promise.resolve(sendReady(pending.options)).finally(() => {
      setJob((old) =>
        old?.pending === pending ? { ...old, pending: undefined } : old,
      );
    });
  }, [pending, invalid, canSend, sendLoading, sendReady]);
  function retry(selected: Entry[] = failures) {
    if (!current) return;
    void start(
      selected.map(({ source, paths }) => ({ source, paths })),
      { ...current, items },
    );
  }
  function useSuccessful() {
    if (!current || !done || !ids.length) return;
    setJob({
      ...current,
      items: items.filter((item) => !item.error),
      attempt: current.attempt + 1,
    });
  }
  const label = status.isError
    ? t('pdfChat.checkFailed')
    : items.length === 1 && failures.length
      ? t('pdfChat.' + failures[0].error)
      : done && !failures.length
        ? t('pdfChat.ready', {
            count: items.reduce(
              (sum, item) => sum + (item.doc?.chunk_count || 0),
              0,
            ),
          })
        : t('pdfChat.progress', {
            count: ids.length,
            total: items.length,
            failed: failures.length,
          });
  const choose = () => picker.current?.click();
  const chooseFolder = () => folder.current?.click();
  return (
    <div
      onDragEnterCapture={drag}
      onDragOverCapture={drag}
      onDragLeave={leave}
      onDropCapture={drop}
      className={dragging ? 'rounded-3xl ring-2 ring-accent-primary' : ''}
    >
      <input
        type="file"
        multiple
        className="hidden"
        ref={picker}
        onChange={selected}
        aria-label={t('pdfChat.add', { name })}
      />
      <input
        type="file"
        multiple
        className="hidden"
        ref={folder}
        {...{ webkitdirectory: '' }}
        onChange={selected}
        aria-label={t('pdfChat.folder')}
      />
      {preview && (
        <ImportPreview
          preview={preview}
          name={name}
          close={() => setPreview(undefined)}
          confirm={(entries) => void start(entries)}
        />
      )}
      {current ? (
        <div
          className="mb-2 flex flex-wrap items-center gap-3 rounded-2xl border border-border-default bg-bg-card px-4 py-2.5 text-sm"
          data-testid="chat-pdf"
        >
          {status.isError || failures.length ? (
            <TriangleAlert className="size-5 text-red-500" />
          ) : done ? (
            <CheckCircle2 className="size-5 text-accent-primary" />
          ) : (
            <LoaderCircle className="size-5 animate-spin text-accent-primary" />
          )}
          <div className="min-w-0 flex-1 basis-44">
            <div className="truncate font-medium" title={current.name}>
              {current.name}
            </div>
            <div
              role="status"
              className="break-words text-xs text-muted-foreground"
            >
              <a
                className="underline underline-offset-2"
                href={'/dataset/files/' + encodeURIComponent(datasetId)}
                target="_blank"
                rel="noreferrer"
              >
                {name}
              </a>{' '}
              · {label}
              {current.submitting && ' · ' + t('pdfChat.uploading')}
              {pending &&
                ' · ' + t(blocked ? 'pdfChat.paused' : 'pdfChat.auto')}
            </div>
            {!done && (
              <progress
                className="mt-1 h-1 w-full"
                max={items.length}
                value={ids.length + failures.length}
              />
            )}
          </div>
          {status.isError && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void status.refetch()}
            >
              {t('pdfChat.refresh')}
            </Button>
          )}
          {done && failures.length > 0 && (
            <>
              <Button size="sm" disabled={sendLoading} onClick={() => retry()}>
                {t('pdfChat.retry')}
              </Button>
              {!!ids.length && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={sendLoading}
                  onClick={useSuccessful}
                >
                  {t('pdfChat.partial', { count: ids.length })}
                </Button>
              )}
            </>
          )}
          {pending ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setJob({ ...current, pending: undefined })}
            >
              {t('pdfChat.cancel')}
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setJob({ ...current, wholeLibrary: !current.wholeLibrary })
                }
                disabled={sendLoading}
                title={t('pdfChat.switch')}
                aria-pressed={focused}
              >
                {focused ? t('pdfChat.only') : t('pdfChat.all')} ⇄
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={sendLoading || current.submitting}
                title={t('pdfChat.dismiss')}
                aria-label={t('pdfChat.dismiss')}
                onClick={() => setJob(undefined)}
              >
                <X className="size-4" />
              </Button>
            </>
          )}
          <details className="min-w-0 basis-full text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              {t('pdfChat.details', { count: items.length })}
            </summary>
            <div className="mt-2 max-h-40 overflow-y-auto">
              {items.map((item) => (
                <div className="mb-1 break-all" key={item.source.hash}>
                  {item.paths.join(' · ')} —{' '}
                  {item.error
                    ? t('pdfChat.' + item.error)
                    : ready(item.doc)
                      ? t('pdfChat.reuse')
                      : item.doc?.ingestion_status || t('pdfChat.queued')}
                  {done && item.error && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={sendLoading}
                      onClick={() => retry([item])}
                    >
                      {t('pdfChat.retryOne')}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </details>
        </div>
      ) : (
        <div className="mb-1 flex flex-wrap items-center gap-2 px-2 text-xs text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="max-w-full gap-1.5 text-accent-primary"
            disabled={!canAdd}
            onClick={choose}
          >
            <FilePlus2 className="size-4 shrink-0" />
            <span className="truncate">{t('pdfChat.add', { name })}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!canAdd}
            onClick={chooseFolder}
          >
            <FolderUp className="size-4" />
            {t('pdfChat.folder')}
          </Button>
          <span>{t(checking ? 'pdfChat.checking' : 'pdfChat.hint')}</span>
        </div>
      )}
      <NextMessageInput
        {...input}
        disabled={disabled || !!pending}
        sendDisabled={input.sendDisabled || blocked || !!pending}
        showUploadIcon={!active}
        blockAttachments={active}
        showReasoning={!focused}
        showInternet={!focused && input.showInternet}
        datasetUploadAction={
          !active && (
            <>
              <DropdownMenuItem
                disabled={!canAdd}
                onSelect={choose}
                justifyBetween={false}
              >
                <FilePlus2 className="size-4" />
                {t('pdfChat.add', { name })}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!canAdd}
                onSelect={chooseFolder}
                justifyBetween={false}
              >
                <FolderUp className="size-4" />
                {t('pdfChat.folder')}
              </DropdownMenuItem>
            </>
          )
        }
        onPressEnter={submit}
      />
    </div>
  );
}
