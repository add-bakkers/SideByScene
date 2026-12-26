// beat.count と拡張内の count はホストを含む。画面にはゲスト席だけを表示する。
(() => {
  'use strict';
  const maxGuests = 8;
  function guestCount(total) {
    return Number.isInteger(total) && total >= 1 && total <= maxGuests + 1 ? total - 1 : null;
  }
  globalThis.SideBySceneRoomCapacity = Object.freeze({ maxGuests, guestCount });
})();
