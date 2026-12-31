import {
  NextMessageInput,
  type NextMessageInputOnPressEnterParameter,
} from '@/components/message-input/next';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { IngestionTaskStatus } from '@/constants/knowledge';
import {
  useUploadDocument,
  useRunDocument,
} from '@/hooks/use-document-request';
import { ThinkingMode } from '@/hooks/use-thinking-level';
import type { IDocumentInfo } from '@/interfaces/database/document';
import { listDocument } from '@/services/knowledge-service';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  FilePlus2,
  FileText,
  LoaderCircle,
  X,
  TriangleAlert,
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

type SendOptions = NextMessageInputOnPressEnterParameter & {
  focusDocumentId?: string;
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
  id?: string;
  error?: string;
  started?: number;
  wholeLibrary?: boolean;
  pending?: { options: SendOptions; question: string };
};

const Finished = new Set([
  IngestionTaskStatus.COMPLETED,
  IngestionTaskStatus.FAILED,
  IngestionTaskStatus.STOPPED,
]);
const isPdf = (file: File) => /\.pdf$/i.test(file.name);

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
  const picker = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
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
    !!datasetId;
  const name = datasetName || t('pdfChat.library');

  useEffect(() => {
    onPdfActive(active);
    return () => onPdfActive(false);
  }, [active, onPdfActive]);

  // Leaving the conversation abandons only the local pending question.
  // A submitted ingestion continues on the server.
  // React Router may commit the new session URL after the send callback.
  if (current?.nextSession && current.nextSession === conversationId) {
    setJob({ ...current, session: conversationId, nextSession: undefined });
  }
  if (job && !current) {
    setJob(undefined);
    setDragging(false);
  }

  const id = current?.id;
  const started = current?.started;
  const status = useQuery({
    queryKey: ['chat-pdf-progress', datasetId, id, started],
    enabled: !!id && !!started,
    gcTime: 0,
    retry: 2,
    refetchInterval: (query) => {
      const state = query.state.data?.ingestion_status;
      return query.state.status === 'error' || (state && Finished.has(state))
        ? false
        : 3000;
    },
    queryFn: async () => {
      if (!id) throw new Error('Missing document');
      const { data } = await listDocument(
        { id: datasetId, page: 1, page_size: 1 },
        { ids: [id] },
      );
      const doc: IDocumentInfo | undefined = data?.data?.docs?.find(
        (d: IDocumentInfo) => d.id === id && d.dataset_id === datasetId,
      );
      if (data.code !== 0 || !doc) throw new Error('Document unavailable');
      if (
        (!doc.ingestion_status ||
          doc.ingestion_status === IngestionTaskStatus.UNSTART) &&
        started &&
        Date.now() - started > 60000
      )
        throw new Error('Task not started');
      return doc;
    },
  });
  const doc = status.data;
  const complete = doc?.ingestion_status === IngestionTaskStatus.COMPLETED;
  const failed =
    doc?.ingestion_status === IngestionTaskStatus.FAILED ||
    doc?.ingestion_status === IngestionTaskStatus.STOPPED;
  const error =
    current?.error ||
    (status.isError
      ? t('pdfChat.checkFailed')
      : failed
        ? t('pdfChat.failed')
        : complete && !(doc.chunk_count > 0)
          ? t('pdfChat.empty')
          : '');
  const ready = complete && !error && !!id;
  const queued = !!current?.pending;
  const focused = active && !current.wholeLibrary;
  const progress = Math.min(
    99,
    Math.max(0, Math.round((doc?.progress || 0) * 100)),
  );

  async function begin(file: File) {
    if (!canAdd) return;
    if (!isPdf(file) || !file.size) {
      toast.error(t('pdfChat.one'));
      return;
    }
    if (saving.current) {
      toast.info(t('pdfChat.uploading'));
      return;
    }
    saving.current = true;
    const upload: Upload = {
      session: conversationId,
      dataset: datasetId,
      name: file.name,
    };
    setJob(upload);
    // A later session must never pick up an earlier session's upload.
    function update(values: Partial<Upload>) {
      setJob((previous) =>
        previous?.session === upload.session &&
        previous.dataset === upload.dataset &&
        previous.name === upload.name
          ? { ...previous, ...values }
          : previous,
      );
    }
    let documentId: string | undefined;
    try {
      const result = await uploadDocument([file]);
      const record = result?.data?.[0];
      if (!record?.id || (result.code !== 0 && result.code !== 500)) {
        update({ error: t('pdfChat.uploadFailed') });
        return;
      }
      documentId = record.id;
      update({ id: documentId });
      const code = await runDocumentByIds({
        documentIds: [documentId],
        run: 1,
      });
      if (code !== 0) {
        update({ error: t('pdfChat.startFailed') });
        return;
      }
      update({ started: Date.now(), name: record.name || file.name });
    } catch {
      update({
        error: t(documentId ? 'pdfChat.startFailed' : 'pdfChat.uploadFailed'),
      });
    } finally {
      saving.current = false;
    }
  }

  const sendReady = useCallback(
    (options: SendOptions) => {
      const onSessionReady = (session: string) =>
        setJob((previous) =>
          previous && previous.session === conversationId
            ? {
                ...previous,
                nextSession: session !== conversationId ? session : undefined,
                pending: undefined,
              }
            : previous,
        );
      return onPressEnter({
        ...options,
        onSessionReady,
        ...(focused && {
          focusDocumentId: id,
          enableThinking: ThinkingMode.Agentic,
          enableInternet: false,
        }),
      });
    },
    [conversationId, focused, id, onPressEnter],
  );

  function submit(options: SendOptions) {
    if (!current) return onPressEnter(options);
    if (queued || error || disabled || sendLoading || !value.trim()) return;
    if (!ready) {
      setJob({ ...current, pending: { options, question: value } });
      return;
    }
    return sendReady(options);
  }

  const pending = current?.pending;
  const sent = useRef<Upload['pending']>(undefined);
  const invalid = !!error || disabled || pending?.question !== value;
  if (current && pending && invalid) setJob({ ...current, pending: undefined });
  useEffect(() => {
    if (
      !pending ||
      invalid ||
      !ready ||
      sendLoading ||
      sent.current === pending
    )
      return;
    sent.current = pending;
    void Promise.resolve(sendReady(pending.options)).finally(() => {
      setJob((previous) =>
        previous?.pending === pending
          ? { ...previous, pending: undefined }
          : previous,
      );
    });
  }, [pending, invalid, ready, sendLoading, sendReady]);

  function choosePdf() {
    picker.current?.click();
  }
  function selected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void begin(file);
  }
  function drag(event: DragEvent<HTMLDivElement>) {
    if (
      !Array.from(event.dataTransfer.items).some(
        (item) => item.type === 'application/pdf',
      )
    )
      return;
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
    const files = Array.from(event.dataTransfer.files);
    if (!files.some(isPdf) && !active) return;
    event.preventDefault();
    event.stopPropagation();
    if (files.length !== 1 || !canAdd || !isPdf(files[0])) {
      toast.error(t('pdfChat.one'));
      return;
    }
    void begin(files[0]);
  }
  function clear() {
    setJob(undefined);
  }
  function cancelPending() {
    setJob((previous) => previous && { ...previous, pending: undefined });
  }
  function toggleScope() {
    setJob(
      (previous) =>
        previous && { ...previous, wholeLibrary: !previous.wholeLibrary },
    );
  }
  function refresh() {
    void status.refetch();
  }

  const label =
    error ||
    (ready
      ? t('pdfChat.ready', { count: doc.chunk_count })
      : !id
        ? t('pdfChat.uploading')
        : progress
          ? t('pdfChat.processing', { progress })
          : t('pdfChat.queued'));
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
        accept=".pdf,application/pdf"
        className="hidden"
        ref={picker}
        onChange={selected}
        aria-label={t('pdfChat.add', { name })}
      />
      {current ? (
        <div
          className="mb-2 flex flex-wrap items-center gap-3 rounded-2xl border border-border-default bg-bg-card px-4 py-2.5 text-sm"
          data-testid="chat-pdf"
        >
          {error ? (
            <TriangleAlert className="size-5 text-red-500" />
          ) : ready ? (
            <CheckCircle2 className="size-5 text-accent-primary" />
          ) : (
            <LoaderCircle className="size-5 animate-spin text-accent-primary" />
          )}
          <div className="min-w-0 flex-1 basis-44">
            <div className="truncate font-medium" title={current.name}>
              {current.name}
            </div>
            <div className="text-xs text-muted-foreground" role="status">
              <a
                className="underline underline-offset-2"
                href={'/dataset/files/' + encodeURIComponent(datasetId)}
                target="_blank"
                rel="noreferrer"
              >
                {name}
              </a>{' '}
              · {label}
              {queued && !error && ' · ' + t('pdfChat.auto')}
            </div>
          </div>
          {status.isError && (
            <Button type="button" size="sm" variant="ghost" onClick={refresh}>
              {t('pdfChat.refresh')}
            </Button>
          )}
          {queued ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={cancelPending}
            >
              {t('pdfChat.cancel')}
            </Button>
          ) : (
            <>
              {!error && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={toggleScope}
                  disabled={sendLoading}
                  title={t('pdfChat.switch')}
                  aria-pressed={focused}
                >
                  {focused ? t('pdfChat.only') : t('pdfChat.all')} ⇄
                </Button>
              )}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={sendLoading}
                title={t('pdfChat.dismiss')}
                aria-label={t('pdfChat.dismiss')}
                onClick={clear}
              >
                <X className="size-4" />
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="mb-1 flex flex-wrap items-center gap-2 px-2 text-xs text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="max-w-full gap-1.5 text-accent-primary"
            disabled={!canAdd}
            onClick={choosePdf}
          >
            <FilePlus2 className="size-4 shrink-0" />
            <span className="truncate">{t('pdfChat.add', { name })}</span>
          </Button>
          <span>{t('pdfChat.hint')}</span>
        </div>
      )}
      <NextMessageInput
        {...input}
        disabled={disabled || queued}
        sendDisabled={input.sendDisabled || !!error || queued}
        showUploadIcon={!active}
        blockAttachments={active}
        showReasoning={!focused}
        showInternet={!focused && input.showInternet}
        datasetUploadAction={
          !active && (
            <DropdownMenuItem
              disabled={!canAdd}
              onSelect={choosePdf}
              justifyBetween={false}
            >
              <FileText className="size-4" />
              {t('pdfChat.add', { name })}
            </DropdownMenuItem>
          )
        }
        onPressEnter={submit}
      />
    </div>
  );
}
