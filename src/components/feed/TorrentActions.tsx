import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Download, ChevronDown } from 'lucide-react';
import type { Article, FeedEnclosure } from '@/types';
import { Button } from '@/components/ui/Button';
import {
  collectMagnets,
  collectTorrents,
  copyText,
  downloadTorrent,
  formatFileSize,
  sanitizeTorrentFilename,
} from '@/lib/chrome/torrent';
import { cn } from '@/lib/utils';
import { showDownloadToast } from '@/lib/chrome/download-toast';

interface TorrentActionsProps {
  article: Article;
}

/**
 * 种子下载条。
 *
 * 视觉上参考 Feedbro 的 enclosure caption：紧凑、不抢正文视觉。
 * 单个附件直接下载；多个附件给出下拉选择。
 */
export const TorrentActions: React.FC<TorrentActionsProps> = ({ article }) => {
  const { t } = useTranslation();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [menuOpen, setMenuOpen] = useState(false);

  const torrents = collectTorrents(article);
  const magnet = collectMagnets(article)[0];
  // 有些站用 length=1 作为占位，不能显示成 0B/1B 误导用户
  const reportedSize = article.size && !/^[01]\s*B$/i.test(article.size.trim())
    ? article.size.trim()
    : undefined;
  const enclosureLength = torrents[0]?.length;
  const size = reportedSize
    ?? (enclosureLength && enclosureLength > 1 ? formatFileSize(enclosureLength) : undefined);

  const handleCopy = async () => {
    if (!magnet) return;
    const ok = await copyText(magnet);
    setCopyState(ok ? 'copied' : 'failed');
    window.setTimeout(() => setCopyState('idle'), 2000);
  };

  const handleDownload = (enclosure: FeedEnclosure) => {
    downloadTorrent(enclosure.url, enclosure.title || article.title);
    setMenuOpen(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      {torrents.length > 0 ? (
        <div className="relative">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (torrents.length === 1) {
                handleDownload(torrents[0]);
              } else {
                setMenuOpen(open => !open);
              }
            }}
            className="gap-1"
          >
            <Download className="h-4 w-4" />
            {t('articleReader.downloadAttachment')}
            {torrents.length > 1 && <ChevronDown className="h-3 w-3" />}
          </Button>

          {menuOpen && torrents.length > 1 && (
            <div className="absolute left-0 top-full z-20 mt-1 min-w-[240px] rounded-md border border-gray-200 bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-800">
              {torrents.map(enclosure => {
                const label = enclosure.title || sanitizeTorrentFilename(article.title);
                const enclosureSize = formatFileSize(enclosure.length);
                return (
                  <button
                    key={enclosure.url}
                    onClick={() => handleDownload(enclosure)}
                    className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
                  >
                    <Download className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-gray-400" />
                    <span className="flex-1 break-all">
                      {label}
                      {enclosureSize && (
                        <span className="ml-1 text-xs text-gray-500">({enclosureSize})</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : !magnet ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => showDownloadToast(t('articleReader.noAttachmentDownload'))}
        >
          {t('articleReader.noAttachment')}
        </Button>
      ) : null}

      {magnet && (
        <Button variant="ghost" size="sm" onClick={() => void handleCopy()} className="gap-1">
          {copyState === 'copied' ? (
            <Check className="h-4 w-4 text-green-600" />
          ) : (
            <Copy className="h-4 w-4" />
          )}
          {copyState === 'copied'
            ? t('articleReader.magnetCopied')
            : copyState === 'failed'
              ? t('articleReader.magnetCopyFailed')
              : t('articleReader.copyMagnet')}
        </Button>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
        {article.seeders !== undefined && (
          <span className="inline-flex items-center gap-0.5">
            <span
              className={cn(
                'inline-block h-2 w-2 rounded-full',
                article.seeders >= 10 ? 'bg-green-500' : 'bg-gray-300 dark:bg-gray-600'
              )}
            />
            {t('articleReader.seeders')} {article.seeders}
          </span>
        )}
        {size && <span>{size}</span>}
      </div>
    </div>
  );
};
