/**
 * 下载操作的轻量反馈提示。
 *
 * 下载是浏览器接管的行为，页面拿不到最终结果，用户点了之后容易不确定
 * 是否生效。这里用一个固定定位的小浮层立即给出「已开始下载」之类的反馈，
 * 阅读器与弹窗共用。
 *
 * 刻意不依赖 React：调用点可能不在 React 树内（例如工具函数里），
 * 直接用原生 DOM 更快也更省事。样式用内联，避免依赖 Tailwind 的构建产物。
 */

const TOAST_ATTRIBUTE = 'data-download-toast';
const DEFAULT_DURATION_MS = 2000;

let hideTimer: number | null = null;

const TOAST_STYLE = {
  position: 'fixed',
  left: '50%',
  bottom: '32px',
  transform: 'translateX(-50%)',
  zIndex: '9999',
  maxWidth: '80vw',
  padding: '10px 16px',
  borderRadius: '8px',
  background: 'rgba(17, 24, 39, 0.92)',
  color: '#f9fafb',
  fontSize: '13px',
  lineHeight: '1.4',
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.28)',
  pointerEvents: 'none',
  wordBreak: 'break-all',
} as Partial<CSSStyleDeclaration>;

function createToastElement(): HTMLDivElement {
  const toast = document.createElement('div');
  toast.setAttribute(TOAST_ATTRIBUTE, '');
  toast.setAttribute('role', 'status');
  Object.assign(toast.style, TOAST_STYLE);
  return toast;
}

/** 清掉现有提示与计时器，供测试或重复调用复位 */
export function resetDownloadToastState(): void {
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
  document.querySelectorAll(`[${TOAST_ATTRIBUTE}]`).forEach(node => node.remove());
}

/**
 * 显示一条下载反馈。
 *
 * @param message 展示文案，例如「已开始下载：xxx.torrent」
 * @param durationMs 自动消失时间，默认 2 秒
 */
export function showToast(message: string, durationMs = DEFAULT_DURATION_MS): void {
  if (!message) return;
  if (typeof document === 'undefined') return;

  // 同一时刻只保留一条，避免连续点击把屏幕堆满
  resetDownloadToastState();

  const toast = createToastElement();
  toast.textContent = message;

  document.body.appendChild(toast);

  hideTimer = window.setTimeout(() => {
    toast.remove();
    hideTimer = null;
  }, durationMs);
}

/**
 * 显示一条持续存在的进度提示。
 *
 * 刷新任务可能持续很久，普通 toast 2 秒就消失，用户无法判断是否还在
 * 工作。这里返回 dismiss，完成后再用 showToast 覆盖成结果提示。
 */
export function showProgressToast(message: string): () => void {
  if (!message || typeof document === 'undefined') return () => {};

  resetDownloadToastState();

  const toast = createToastElement();
  toast.setAttribute('aria-live', 'polite');
  Object.assign(toast.style, { display: 'flex', alignItems: 'center', gap: '8px' });

  const spinner = document.createElement('span');
  Object.assign(spinner.style, {
    width: '12px',
    height: '12px',
    flex: '0 0 auto',
    border: '2px solid rgba(249, 250, 251, 0.35)',
    borderTopColor: '#f9fafb',
    borderRadius: '50%',
  } as Partial<CSSStyleDeclaration>);

  const label = document.createElement('span');
  label.textContent = message;
  toast.append(spinner, label);
  document.body.appendChild(toast);

  if (typeof spinner.animate === 'function') {
    spinner.animate(
      [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
      { duration: 800, iterations: Infinity }
    );
  }

  return () => toast.remove();
}

/** 下载场景的语义化别名 */
export function showDownloadToast(message: string, durationMs = DEFAULT_DURATION_MS): void {
  showToast(message, durationMs);
}
