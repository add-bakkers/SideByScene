// YouTubeのページ遷移はタブを再読み込みしないことがある。URLを操作のたびに判定する。
// 同じファイルを監視タブのcontent scriptと拡張のservice workerの両方で読む。
(() => {
  'use strict';

  const HOSTS = new Set(['www.youtube.com', 'youtube.com']);
  const VIDEO_ID = /^[\w-]{11}$/;

  function parse(input) {
    let url;
    try {
      url = new URL(input);
    } catch {
      return null;
    }
    if (url.protocol !== 'https:' || !HOSTS.has(url.hostname)) return null;

    const id = url.pathname === '/watch'
      ? url.searchParams.get('v')
      : url.pathname.match(/^\/live\/([\w-]{11})\/?$/)?.[1];
    return { videoId: id && VIDEO_ID.test(id) ? id : '' };
  }

  function videoId(input = location.href) {
    return parse(input)?.videoId || '';
  }

  globalThis.SideBySceneWatchPage = Object.freeze({ parse, videoId });
})();
