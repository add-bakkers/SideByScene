// YouTubeのボタンとポップアップで共有する。戻り値の copied が false なら
// 呼び出し側が link を選択可能な欄に表示する。
(() => {
  'use strict';

  function requireInviteLink(result) {
    if (result?.ok && result.link) return result.link;
    throw new Error(globalThis.SideBySceneEnglish.display(result?.error) || 'Could not get the sync link.');
  }

  function beginClipboardWrite(inviteRequest) {
    if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') return null;

    // リンクの発行は非同期だが、書き込みの開始にはクリック直後の操作権限が必要。
    // ClipboardItem は中身を Promise で受け取れるので、リンクの完成を後から待てる。
    const textBlob = inviteRequest.then(result => new Blob([requireInviteLink(result)], { type: 'text/plain' }));
    textBlob.catch(() => {}); // 書き込み自体が先に拒否された場合も未処理の例外を残さない。
    try {
      const item = new ClipboardItem({ 'text/plain': textBlob });
      return navigator.clipboard.write([item]).then(() => true, () => false);
    } catch {
      return null;
    }
  }

  function copySelectedText(link) {
    const previousFocus = document.activeElement;
    const field = document.createElement('textarea');
    field.className = 'rs-copy-buffer';
    field.lang = 'en';
    field.value = link;
    field.setAttribute('aria-label', 'Sync link');
    document.body.append(field);
    try {
      field.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      field.remove();
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    }
  }

  async function copyInvitation(inviteRequest) {
    const pendingWrite = beginClipboardWrite(inviteRequest);
    const result = await inviteRequest;
    const link = requireInviteLink(result);
    if (pendingWrite && await pendingWrite) return { ...result, copied: true };

    try {
      await navigator.clipboard.writeText(link);
      return { ...result, copied: true };
    } catch {
      return { ...result, copied: copySelectedText(link) };
    }
  }

  globalThis.SideBySceneClipboard = { copyInvitation };
})();
