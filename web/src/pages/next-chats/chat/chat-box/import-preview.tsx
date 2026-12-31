import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  groupFiles,
  ready,
  type Entry,
  type previewFiles,
} from './chat-import';

export type Preview = Awaited<ReturnType<typeof previewFiles>>;
export function ImportPreview({
  preview,
  name,
  close,
  confirm,
}: {
  preview: Preview;
  name: string;
  close: () => void;
  confirm: (items: Entry[]) => void;
}) {
  const { t } = useTranslation();
  const { sources, existing } = preview;
  const usable = sources.filter((source) => !source.skip);
  const formats = Array.from(new Set(usable.map((source) => source.ext)));
  const [excluded, setExcluded] = useState(
    () =>
      new Set(
        usable.filter(
          (s) => s.file.name === '全库清单.txt' && sources.length > 1,
        ),
      ),
  );
  const chosen = usable.filter((source) => !excluded.has(source));
  const items = groupFiles(chosen, existing);
  const reused = items.filter((item) => ready(item.doc)).length;
  const added = items.filter((item) => !item.doc).length;
  const size = sources.reduce((sum, s) => sum + s.file.size, 0);
  const tooMany = items.length > 4096;
  const firstPaths = new Set(items.map((item) => item.source));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">
            {t('pdfChat.preview', { name })}
          </DialogTitle>
          <DialogDescription>
            {t('pdfChat.summary', {
              count: sources.length,
              size: (size / 1000000).toFixed(2),
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-3 text-sm">
          {formats.map((ext) => {
            const group = usable.filter((s) => s.ext === ext);
            const count = group.filter((s) => !excluded.has(s)).length;
            return (
              <label key={ext} className="flex items-center gap-1.5 break-all">
                <input
                  type="checkbox"
                  checked={count === group.length}
                  ref={(el) => {
                    if (el)
                      el.indeterminate = count > 0 && count < group.length;
                  }}
                  onChange={(e) => {
                    const next = new Set(excluded);
                    for (const source of group)
                      if (e.target.checked) next.delete(source);
                      else next.add(source);
                    setExcluded(next);
                  }}
                />
                {ext.toUpperCase()} {count}/{group.length}
              </label>
            );
          })}
        </div>
        <div className="rounded-xl bg-bg-card p-3 text-sm leading-6">
          <p>
            {t('pdfChat.counts', {
              added,
              reused,
              waiting: items.length - added - reused,
            })}
          </p>
          <p className="text-muted-foreground">
            {t('pdfChat.skipped', {
              duplicates: chosen.length - items.length,
              skipped: sources.length - usable.length,
              excluded: excluded.size,
            })}
          </p>
        </div>
        <div className="max-h-[32vh] min-w-0 overflow-auto text-xs">
          {[...sources]
            .sort((a, b) => Number(!!b.skip) - Number(!!a.skip))
            .map((s, i) => (
              <label
                key={i}
                className="flex items-start gap-2 border-b border-border-default py-2"
              >
                <input
                  type="checkbox"
                  disabled={!!s.skip}
                  checked={!s.skip && !excluded.has(s)}
                  onChange={(e) => {
                    const next = new Set(excluded);
                    if (e.target.checked) next.delete(s);
                    else next.add(s);
                    setExcluded(next);
                  }}
                />
                <span className="min-w-0 flex-1 break-all">{s.path}</span>
                <span
                  className={s.skip ? 'text-red-500' : 'text-muted-foreground'}
                >
                  {s.skip
                    ? t('pdfChat.' + s.skip)
                    : excluded.has(s)
                      ? '—'
                      : !firstPaths.has(s)
                        ? t('pdfChat.duplicate')
                        : !existing.has(s.hash)
                          ? t('pdfChat.newFile')
                          : ready(existing.get(s.hash))
                            ? t('pdfChat.reuse')
                            : t('pdfChat.queued')}
                </span>
              </label>
            ))}
        </div>
        {tooMany && <p role="alert">{t('pdfChat.limit')}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            disabled={!items.length || tooMany}
            onClick={() => confirm(items)}
          >
            {t('pdfChat.confirm', { count: items.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
