// 파일 크기 줄이기, after PDF Expert's 「Reduce File Size」 with lossless only:
// the worker makes a smaller copy of the document as it is now, and 다른 이름으로
// 저장 writes it as a new file. The document goes on by its own file, as after
// a flattened copy: a later save starts from that file, not from the copy.
import { closeSheet, showSheet, showToast } from './dom.ts';
import { sizeLabel, type Saver, type Target } from './save.ts';
import type { PdfWorker } from './worker-client.ts';

/** Makes the smaller copy of document `doc`, whose file is `target`, while a sheet shows it is being made; then saves it, or says why not. */
export async function compress(worker: PdfWorker, saver: Saver, doc: number, target: Target): Promise<void> {
  const busy = document.createElement('progress');
  showSheet({
    title: '파일 크기를 줄이는 중',
    text: '글자와 그림의 화질은 그대로 두고 다시 압축합니다. 큰 파일은 시간이 걸릴 수 있습니다.',
    content: [busy],
    actions: [{ label: '취소' }],
  });
  const bytes = await worker.request('compress', doc, {}).catch(() => null);
  // closed by 취소, or by another document
  if (!busy.isConnected) return;
  closeSheet();
  if (!bytes) return showToast('파일 크기를 줄이지 못했습니다');
  const text = reduction(target.size, bytes.byteLength);
  if (!text) {
    return showSheet({
      icon: 'info',
      title: '파일 크기를 더 줄일 수 없습니다',
      text: `화질을 그대로 두고 다시 압축해도 지금 크기(${sizeLabel(target.size)})보다 작아지지 않아 저장하지 않았습니다. 이미 압축된 파일이나 사진·스캔이 대부분인 파일은 줄지 않을 수 있습니다.`,
      actions: [{ label: '닫기' }],
    });
  }
  await saver.saveAs(undefined, { bytes, text });
}

/** What the sheet says of a copy of `after` bytes made from a file of `before` bytes; null when the copy is not smaller. */
export function reduction(before: number, after: number): string | null {
  if (after >= before) return null;
  const cut = Math.round(100 - (after * 100) / before);
  return `${sizeLabel(before)}에서 ${sizeLabel(after)}로 ${cut ? `${cut}%` : '1% 미만'} 줄어듭니다. 글자와 그림의 화질은 그대로이고, 새 파일로 저장합니다.`;
}
