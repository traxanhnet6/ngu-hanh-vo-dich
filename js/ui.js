/**
 * ui.js — Quản lý toàn bộ giao diện DOM, HUD, Vòng Tương Sinh, Bảng nhân vật,
 * Túi đồ (Bag), Thanh kỹ năng, Bảng gục ngã (Death), Tổng kết farm, Minimap, Hộp thoại.
 * Tuyệt đối không dùng emoji theo Hard Art Law.
 */
(function (global) {
  'use strict';

  var player = null;
  var mapData = null;
  var stateAPI = null;
  var audioAPI = null;
  var combatAPI = null;
  var monstersAPI = null;

  // Đợt N1STATS: ô trang bị có thể là chuỗi id (cũ) hoặc object N1
  // { id, quality, refineLevel, affixes, crafter } — mọi chỗ tra id phải
  // qua hàm này (gương của GameState.equipmentIdOf).
  function equipmentIdOf(value) {
    if (!value) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && typeof value.id === 'string') return value.id;
    return null;
  }

  // Tên phẩm rèn (gương QUALITY_RANKS.name của module N1) + thoát HTML
  // cho tên người chế tác (tên người chơi, không tin cậy khi chèn HTML).
  var N1_QUALITY_NAMES = { ha: 'Hạ phẩm', trung: 'Trung phẩm', thuong: 'Thượng phẩm', cuc: 'Cực phẩm' };
  function escapeHtmlText(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  // Khối dữ liệu N1 cho thẻ đồ đang mặc: phẩm, tinh luyện, dòng phụ, ký tên.
  function equipN1Html(eq) {
    if (!eq || typeof eq !== 'object') return '';
    var lines = [];
    lines.push('<div class="detail-stat-line">Phẩm rèn: <b>' + (N1_QUALITY_NAMES[eq.quality] || 'Hạ phẩm') + '</b></div>');
    if (eq.refineLevel) lines.push('<div class="detail-stat-line">Tinh luyện: <b>+' + eq.refineLevel + '</b></div>');
    var affixes = Array.isArray(eq.affixes) ? eq.affixes : [];
    for (var i = 0; i < affixes.length; i++) {
      var a = affixes[i];
      if (!a) continue;
      lines.push('<div class="detail-stat-line">' + escapeHtmlText(a.name || 'Dòng phụ') + ' <b>+' + (a.value || 0) + (a.unit || '') + '</b></div>');
    }
    if (eq.crafter) lines.push('<div class="detail-stat-line">[Chế tác: ' + escapeHtmlText(eq.crafter) + ']</div>');
    return lines.join('');
  }

  var minimapCanvas = null;
  var minimapCtx = null;
  var minimapBgImg = null;
  var currentMinimapMapId = null;
  // Đợt RETINA: hệ số backing/CSS của bản đồ nhỏ + kích thước CSS gốc.
  // Lưu riêng vì gán canvas.width sẽ PHẢN CHIẾU lên attribute (đọc lại
  // attribute sau khi gán sẽ ra kích thước backing, không còn 150×100).
  var minimapScaleK = 1;
  var minimapCssW = 150;
  var minimapCssH = 100;

  var dialogueState = {
    active: false,
    npc: null,
    step: 0,
    lines: []
  };

  var selectedBagSlot = null;
  var selectedBagContainerId = null;
  var currentBagTab = 'all';
  var currentBagSearch = '';
  var tuiKhoAPI = null;

  /**
   * Khởi tạo giao diện người dùng
   */
  // Đợt UIKIT-INTEGRATE: chọn biến thể khung PC/điện thoại MỘT LẦN lúc khởi
  // động (§5 UI-KIT.md: một bản duy nhất suốt phiên, không đổi giữa chừng)
  // + nối dây các nút mới của đợt. Không đổi logic game.
  function applyUIKitVariant() {
    if (typeof document === 'undefined' || !document.body) return;
    var coarse = false;
    try { coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch (e) { coarse = false; }
    var narrow = false;
    try { narrow = window.innerWidth <= 640; } catch (e) { narrow = false; }
    document.body.classList.add('uikit');
    document.body.classList.add((coarse || narrow) ? 'uikit-phone' : 'uikit-pc');
  }

  // Quyết định 7: nút mở rộng của thanh công cụ trên điện thoại.
  function wireUIKitToolbar() {
    var more = document.getElementById('btn-toolbar-more');
    if (!more || more.dataset.wired) return;
    more.dataset.wired = '1';
    more.addEventListener('click', function () {
      var bar = document.getElementById('hud-toolbar');
      if (!bar) return;
      var expanded = bar.classList.toggle('uikit-toolbar-show-all');
      more.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      var label = more.querySelector('.hud-tool-label');
      if (label) label.textContent = expanded ? 'Thu gọn' : 'Thêm';
      if (audioAPI) audioAPI.playClick();
    });
  }

  // Quyết định 9: nút mở rộng hàng dùng nhanh ở khổ hẹp hơn cả 360dp.
  function wireUIKitQuickToggle() {
    var tog = document.getElementById('btn-quick-slots-toggle');
    if (!tog || tog.dataset.wired) return;
    tog.dataset.wired = '1';
    tog.addEventListener('click', function () {
      var row = document.getElementById('quick-slots');
      if (!row) return;
      var expanded = row.classList.toggle('uikit-quick-expanded');
      tog.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      tog.title = expanded ? 'Thu hàng dùng nhanh' : 'Mở hàng dùng nhanh';
      if (audioAPI) audioAPI.playClick();
    });
  }

  function initUI(playerObj, mapObj) {
    player = playerObj;
    mapData = mapObj || (typeof window !== 'undefined' ? window.MapData : null);
    stateAPI = typeof window !== 'undefined' ? window.GameState : null;
    audioAPI = typeof window !== 'undefined' ? window.GameAudio : null;
    combatAPI = typeof window !== 'undefined' ? window.GameCombat : null;
    monstersAPI = typeof window !== 'undefined' ? window.GameMonsters : null;
    tuiKhoAPI = typeof window !== 'undefined' ? window.GameTuiKho : null;
    if (player) {
      if (stateAPI && stateAPI.ensureTuiKho) stateAPI.ensureTuiKho(player);
      if (player.tuiKho) selectedBagContainerId = player.tuiKho.defaultContainerId;
    }

    if (typeof document === 'undefined') return;

    applyUIKitVariant();
    wireUIKitToolbar();
    wireUIKitQuickToggle();

    minimapCanvas = document.getElementById('minimap-canvas');
    if (minimapCanvas) {
      minimapCtx = minimapCanvas.getContext('2d');
      // Đợt RETINA: backing store × DPR (trần 2). Kích thước CSS gốc chỉ
      // đọc đúng ở lần đầu (trước khi gán .width phản chiếu attribute),
      // nên lần sau dùng lại biến đã lưu để không nhân dồn.
      try {
        var mmDpr = (typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' &&
          isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0) ? Math.min(2, window.devicePixelRatio) : 1;
        if (!minimapCanvas.dataset.retinaSized) {
          minimapCssW = parseInt(minimapCanvas.getAttribute('width') || '150', 10) || 150;
          minimapCssH = parseInt(minimapCanvas.getAttribute('height') || '100', 10) || 100;
          minimapCanvas.dataset.retinaSized = '1';
        }
        minimapScaleK = mmDpr;
        minimapCanvas.width = Math.round(minimapCssW * mmDpr);
        minimapCanvas.height = Math.round(minimapCssH * mmDpr);
      } catch (e) {}
      updateMinimapBackground();
    }

    bindEvents();
    wireQuickSlots();
    renderRingWidget();
    refreshHUD();
    if (typeof window !== 'undefined' && window.GameLinhDien && window.GameLinhDien.attach) {
      window.GameLinhDien.attach(playerObj);
    }
    if (typeof window !== 'undefined' && window.GameDanPhong && window.GameDanPhong.attach) {
      window.GameDanPhong.attach(playerObj);
    }
    if (typeof window !== 'undefined' && window.GameTieuMoc && window.GameTieuMoc.attach) {
      window.GameTieuMoc.attach(playerObj);
    }
    if (typeof window !== 'undefined' && window.GameDotPha && window.GameDotPha.attach) {
      window.GameDotPha.attach(playerObj);
    }
    if (typeof window !== 'undefined' && window.GameKimDan && window.GameKimDan.attach) {
      window.GameKimDan.attach(playerObj);
    }
    // Đợt ƯU TIÊN: Bảng Phong + Nghi Lễ Chọn Đường.
    if (typeof window !== 'undefined' && window.GamePhong && window.GamePhong.attach) {
      window.GamePhong.attach(playerObj);
    }
    if (typeof window !== 'undefined' && window.GameDuongTu && window.GameDuongTu.attach) {
      window.GameDuongTu.attach(playerObj);
    }
    if (typeof window !== 'undefined' && window.GameN1UI && window.GameN1UI.attach) {
      window.GameN1UI.attach(playerObj);
    }
    // Đợt LINHME: Khởi tạo dữ liệu Vườn Linh Mễ và Thức Ăn Buff
    if (typeof window !== 'undefined' && window.GameTongMonFarm && window.GameTongMonFarm.ensureState) {
      window.GameTongMonFarm.ensureState(playerObj);
    }
    if (typeof window !== 'undefined' && window.GameFoodBuff && window.GameFoodBuff.ensureState) {
      window.GameFoodBuff.ensureState(playerObj);
    }
  }

  function updateMinimapBackground() {
    if (!mapData) return;
    if (currentMinimapMapId !== mapData.id) {
      currentMinimapMapId = mapData.id;
      // Đợt M2: map chưa có tranh nền (Tây Lương) thì không đặt src rỗng —
      // minimap vẽ nền phẳng, không bao giờ drawImage ảnh chưa nạp.
      if (mapData.bgImage) {
        minimapBgImg = new Image();
        minimapBgImg.src = mapData.bgImage;
      } else {
        minimapBgImg = null;
      }
      var lbl = document.getElementById('minimap-label');
      if (lbl) {
        lbl.textContent = mapData.name || 'Miếu Hoang';
      }
    }
  }

  /**
   * Gắn các sự kiện click, nút bấm, phím tắt
   */
  function bindEvents() {
    // 1. Vòng tương sinh / Khung nhân vật -> Mở bảng thông tin ngũ hành
    var ringWrap = document.getElementById('tuong-sinh-ring');
    var charFrame = document.getElementById('char-frame');
    var charPanel = document.getElementById('char-panel');
    var closeCharPanel = document.getElementById('close-char-panel');

    function openCharPanel() {
      if (audioAPI) audioAPI.playClick();
      if (typeof window !== 'undefined' && window.GameP2F && window.GameP2F.evaluate && player) {
        try { window.GameP2F.evaluate(player); } catch (e) {}
      }
      updateCharPanelContent();
      charPanel.classList.remove('hidden');
    }

    if (ringWrap) ringWrap.addEventListener('click', openCharPanel);
    if (charFrame) charFrame.addEventListener('click', openCharPanel);
    if (closeCharPanel) {
      closeCharPanel.addEventListener('click', function (e) {
        e.stopPropagation();
        if (audioAPI) audioAPI.playClick();
        charPanel.classList.add('hidden');
      });
    }

    // Đợt SKILL-EQUIP-UI: nút vào tấm Trang Bị Skill trong mục Sổ Chiêu
    // của Bảng Nhân Vật + nút đóng tấm.
    var btnSkillEquip = document.getElementById('btn-open-skill-equip');
    if (btnSkillEquip) btnSkillEquip.addEventListener('click', function () {
      if (audioAPI) audioAPI.playClick();
      openSkillEquip();
    });
    var btnCloseSkillEquip = document.getElementById('close-skill-equip');
    if (btnCloseSkillEquip) btnCloseSkillEquip.addEventListener('click', function () {
      if (audioAPI) audioAPI.playClick();
      closeSkillEquip();
    });

    // 2. Thu gọn / bung bảng nhiệm vụ
    var questHeader = document.getElementById('quest-panel-header');
    var questPanel = document.getElementById('quest-panel');
    if (questHeader && questPanel) {
      questHeader.addEventListener('click', function () {
        if (audioAPI) audioAPI.playClick();
        questPanel.classList.toggle('collapsed');
      });
    }

    // Đợt HUD-TOOLBAR: nút thu/mở thanh công cụ (mặc định thu gọn).
    var btnToolbarToggle = document.getElementById('btn-toolbar-toggle');
    var hudToolbar = document.getElementById('hud-toolbar');
    if (btnToolbarToggle && hudToolbar && !btnToolbarToggle.dataset.wired) {
      btnToolbarToggle.dataset.wired = '1';
      btnToolbarToggle.addEventListener('click', function () {
        if (audioAPI) audioAPI.playClick();
        var expanded = hudToolbar.classList.toggle('hud-toolbar-expanded');
        btnToolbarToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      });
    }

    // 3. Nút Cài đặt
    var btnSettings = document.getElementById('btn-settings');
    var settingsModal = document.getElementById('settings-modal');
    var closeSettings = document.getElementById('close-settings');
    if (btnSettings && settingsModal) {
      btnSettings.addEventListener('click', function () {
        if (audioAPI) audioAPI.playClick();
        openSettingsModal();
      });
    }
    if (closeSettings && settingsModal) {
      closeSettings.addEventListener('click', function () {
        if (audioAPI) audioAPI.playClick();
        settingsModal.classList.add('hidden');
      });
    }

    // 4. Nút Túi Đồ [B]
    var btnBag = document.getElementById('btn-bag');
    var bagModal = document.getElementById('bag-modal');
    var closeBag = document.getElementById('close-bag-modal');

    function toggleBag() {
      if (!bagModal) return;
      if (bagModal.classList.contains('hidden')) {
        openBagModal();
      } else {
        closeBagModal();
      }
    }

    if (btnBag) btnBag.addEventListener('click', toggleBag);
    if (closeBag) closeBag.addEventListener('click', closeBagModal);

    // BAGLAYOUT: hàng nút chức năng + Gift Code trong đầu bảng túi.
    // Mọi nút gọi đúng chức năng đã có, không thêm luồng mới.
    var bagFnRow = document.getElementById('bag-fn-row');
    if (bagFnRow && !bagFnRow.dataset.wired) {
      bagFnRow.dataset.wired = '1';
      bagFnRow.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.bag-fn-btn') : null;
        if (!btn) return;
        var fn = btn.getAttribute('data-bag-fn');
        if (fn === 'gear') {
          var sec = document.querySelector('.bag-equipment-section');
          if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'nearest' });
          return;
        }
        if (fn === 'skills') { closeBagModal(); openCharPanel(); return; }
        if (fn === 'linhdien') {
          closeBagModal();
          var ld = document.getElementById('btn-linhdien');
          if (ld) ld.click();
          return;
        }
        if (fn === 'linhthu') { closeBagModal(); openLinhThu(); return; }
        if (fn === 'settings') { closeBagModal(); openSettingsModal(); return; }
      });
    }
    var bagGiftBtn = document.getElementById('btn-bag-giftcode');
    if (bagGiftBtn && !bagGiftBtn.dataset.wired) {
      bagGiftBtn.dataset.wired = '1';
      bagGiftBtn.addEventListener('click', function () {
        closeBagModal();
        openSettingsModal();
        var input = document.getElementById('giftcode-input');
        if (input) {
          if (input.scrollIntoView) input.scrollIntoView({ block: 'center' });
          setTimeout(function () { try { input.focus(); } catch (err) {} }, 60);
        }
      });
    }

    // Đợt N2: nút Linh Thú (HUD) + Thuần Phục/Hợp Kích (cụm chiến đấu) + lối vào từ Cài Đặt.
    var btnLinhThu = document.getElementById('btn-linhthu');
    if (btnLinhThu && !btnLinhThu.dataset.wired) {
      btnLinhThu.dataset.wired = '1';
      btnLinhThu.addEventListener('click', function () {
        if (audioAPI) audioAPI.playClick();
        var m = document.getElementById('linh-thu-modal');
        if (m && !m.classList.contains('hidden')) closeLinhThu(); else openLinhThu();
      });
    }
    var closeLt = document.getElementById('close-linh-thu-modal');
    if (closeLt && !closeLt.dataset.wired) { closeLt.dataset.wired = '1'; closeLt.addEventListener('click', closeLinhThu); }
    var closeLtBtn = document.getElementById('btn-close-linh-thu-modal');
    if (closeLtBtn && !closeLtBtn.dataset.wired) { closeLtBtn.dataset.wired = '1'; closeLtBtn.addEventListener('click', closeLinhThu); }
    var btnTame = document.getElementById('btn-thuan-phuc');
    if (btnTame && !btnTame.dataset.wired) {
      btnTame.dataset.wired = '1';
      btnTame.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.attemptTame) window.GameEngine.attemptTame();
      });
    }
    var btnHarm = document.getElementById('btn-hop-kich');
    if (btnHarm && !btnHarm.dataset.wired) {
      btnHarm.dataset.wired = '1';
      btnHarm.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.harmonyStrike) window.GameEngine.harmonyStrike();
      });
    }
    var btnLtSettings = document.getElementById('btn-open-linhthu-settings');
    if (btnLtSettings && !btnLtSettings.dataset.wired) {
      btnLtSettings.dataset.wired = '1';
      btnLtSettings.addEventListener('click', function () {
        var sm = document.getElementById('settings-modal');
        if (sm) sm.classList.add('hidden');
        openLinhThu();
      });
    }

    // Phím tắt bàn phím: B mở túi, phím số 1..9 tung chiêu theo thứ tự
    // trên thanh kỹ năng của registry (Đợt K1 — không gán cứng id chiêu).
    window.addEventListener('keydown', function (e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.key === 'b' || e.key === 'B') {
        toggleBag();
      } else if (/^[1-9]$/.test(e.key)) {
        // Đợt ƯU TIÊN: đội hình 8 ô đổi theo đường tu đã chọn.
        var loadoutKey = window.GameSkills ? window.GameSkills.getLoadout(player) : [];
        var keyDef = loadoutKey[parseInt(e.key, 10) - 1];
        if (keyDef && window.GameEngine && window.GameEngine.castSkill) {
          window.GameEngine.castSkill(keyDef.id);
        }
      }
    });

    // 5. Nút kỹ năng: dựng từ registry (tên, icon, tooltip, hành vi bấm đều
    // lấy từ định nghĩa chiêu — thêm chiêu mới chỉ cần thêm dữ liệu + ô nút).
    bindSkillSlots();

    // 5b. Nút hành động theo ngữ cảnh + nút tự tìm đường theo nhiệm vụ
    var btnAction = document.getElementById('btn-action');
    if (btnAction) {
      btnAction.addEventListener('click', function () {
        if (window.GameEngine && window.GameEngine.performContextAction) {
          window.GameEngine.performContextAction();
        }
      });
    }
    var btnAutoPath = document.getElementById('btn-auto-path');
    if (btnAutoPath) {
      btnAutoPath.addEventListener('click', function () {
        if (window.GameEngine && window.GameEngine.toggleAutoQuestPath) {
          window.GameEngine.toggleAutoQuestPath();
        }
      });
    }

    // 6. Death buttons
    var btnReviveSpot = document.getElementById('btn-revive-spot');
    var btnReviveHome = document.getElementById('btn-revive-home');
    if (btnReviveSpot) {
      btnReviveSpot.addEventListener('click', function () {
        if (window.GameEngine && window.GameEngine.handleRevive) {
          window.GameEngine.handleRevive('spot');
        }
      });
    }
    if (btnReviveHome) {
      btnReviveHome.addEventListener('click', function () {
        if (window.GameEngine && window.GameEngine.handleRevive) {
          window.GameEngine.handleRevive('home');
        }
      });
    }

    // 7. Session summary close button
    var btnCloseSummary = document.getElementById('btn-close-summary');
    var closeSummaryX = document.getElementById('close-summary-modal');
    var summaryModal = document.getElementById('session-summary-modal');
    function hideSummary() {
      if (audioAPI) audioAPI.playClick();
      if (summaryModal) summaryModal.classList.add('hidden');
    }
    if (btnCloseSummary) btnCloseSummary.addEventListener('click', hideSummary);
    if (closeSummaryX) closeSummaryX.addEventListener('click', hideSummary);

    // 8. Hộp thoại: click vào box hoặc nhấn Space để tiếp tục
    var dialogueBox = document.getElementById('dialogue-box');
    if (dialogueBox) {
      dialogueBox.addEventListener('click', advanceDialogue);
    }
    window.addEventListener('keydown', function (e) {
      if (dialogueState.active && (e.key === ' ' || e.key === 'Enter')) {
        advanceDialogue();
      }
    });

    // 9. Minimap click -> Danh Mục Khu Vực (Zone Modal)
    var minimapWrap = document.getElementById('minimap-wrap');
    if (minimapWrap) {
      minimapWrap.addEventListener('click', openZoneModal);
    }
    var closeZoneModalBtn = document.getElementById('close-zone-modal');
    var btnCloseZoneModal = document.getElementById('btn-close-zone-modal');
    if (closeZoneModalBtn) closeZoneModalBtn.addEventListener('click', closeZoneModal);
    if (btnCloseZoneModal) btnCloseZoneModal.addEventListener('click', closeZoneModal);

    // 10. Đài Truyền Tống (Teleport Modal)
    var closeTeleportBtn = document.getElementById('close-teleport-modal');
    var btnCloseTeleport = document.getElementById('btn-close-teleport-modal');
    if (closeTeleportBtn) closeTeleportBtn.addEventListener('click', closeTeleportModal);
    if (btnCloseTeleport) btnCloseTeleport.addEventListener('click', closeTeleportModal);

    var tpMieu = document.getElementById('teleport-btn-mieu');
    var tpRungDoc = document.getElementById('teleport-btn-rungdoc');
    var tpTongMon = document.getElementById('teleport-btn-tongmon');
    if (tpMieu) {
      tpMieu.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.teleportTo) {
          window.GameEngine.teleportTo('mieu_hoang', 560, 620);
        }
      });
    }
    if (tpRungDoc) {
      tpRungDoc.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.teleportTo) {
          window.GameEngine.teleportTo('rung-doc', 90, 560);
        }
      });
    }
    if (tpTongMon) {
      tpTongMon.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.teleportTo) {
          window.GameEngine.teleportTo('tong-mon', 960, 1150);
        }
      });
    }

    var tpHoBang = document.getElementById('teleport-btn-hobang');
    if (tpHoBang) {
      tpHoBang.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.teleportTo) {
          window.GameEngine.teleportTo('ho-bang', 90, 640);
        }
      });
    }
    var tpMoLua = document.getElementById('teleport-btn-molua');
    if (tpMoLua) {
      tpMoLua.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.teleportTo) {
          window.GameEngine.teleportTo('mo-lua', 90, 640);
        }
      });
    }
    var tpHoangMac = document.getElementById('teleport-btn-hoangmac');
    if (tpHoangMac) {
      tpHoangMac.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.teleportTo) {
          window.GameEngine.teleportTo('hoang-mac', 90, 640);
        }
      });
    }
    var tpKiemTrung = document.getElementById('teleport-btn-kiemtrung');
    if (tpKiemTrung) {
      tpKiemTrung.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.teleportTo) {
          window.GameEngine.teleportTo('kiem-trung', 90, 640);
        }
      });
    }

    var tpBiCanh = document.getElementById('teleport-btn-bicanh');
    if (tpBiCanh) {
      tpBiCanh.addEventListener('click', function () {
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.teleportTo) {
          window.GameEngine.teleportTo('bi-canh-ngu-hanh', 960, 1150);
        }
      });
    }

    // 11. Đợt 6: zoom camera, thẻ chi tiết túi, đổi đan, hướng dẫn, xóa nhân vật, khóa zoom cử chỉ, cần gậy
    wireZoomControls();
    wireBagDetailControls();
    wirePillExchange();
    wireTutorialAndDelete();
    lockGestureZoom();
    initJoystick();
    wireSettingsExtras();
    wireQuestToggle();
    wireBountyModals();
    wireModauUI(); // Đợt M2: đóng modal dùng chung + chip Hộ Muội
    startClockAndIdleWatch();

    // Đợt LINHME: Canh tác Linh Mễ, Đổi thức ăn, Việc vụ Tông Môn
    wireTongMonFarm();
    wireFoodExchange();
    wireSectQuests();
  }

  // ---------- ĐỢT 6 (mục 15): CÁC ĐIỀU KHIỂN CÀI ĐẶT BỔ SUNG ----------
  var GIFTCODES = {
    'NGUHANH2026': { linhThach: 50, msg: 'Mã quà tặng: nhận 50 Linh Thạch!' },
    'TANTHU': { itemId: 'dan-moc', count: 2, msg: 'Mã quà tặng: nhận 2 Đan Mộc!' },
    'LINHTHACH100K': { linhThach: 100000, msg: 'Mã quà tặng: nhận 100.000 Linh Thạch!' }
  };
  var idleState = { lastActive: Date.now(), mutedByIdle: false };
  var personalTimer = { endAt: 0, interval: null };

  function applyControlLayout(s) {
    if (typeof document === 'undefined') return;
    var layout = (s && s.controlLayout) ? String(s.controlLayout).toUpperCase() : 'C';
    if (layout !== 'A' && layout !== 'B' && layout !== 'C') layout = 'C';
    var lows = layout.toLowerCase();
    document.body.classList.remove('layout-a','layout-b','layout-c','ctl-layout-a','ctl-layout-b','ctl-layout-c','control-layout-a','control-layout-b','control-layout-c');
    document.body.classList.add('layout-' + lows, 'ctl-layout-' + lows, 'control-layout-' + lows);
    if (document.body.dataset) document.body.dataset.controlLayout = layout;
    var sb = document.getElementById('skill-bar');
    if (sb) {
      sb.classList.remove('layout-a','layout-b','layout-c','ctl-layout-a','ctl-layout-b','ctl-layout-c','control-layout-a','control-layout-b','control-layout-c');
      sb.classList.add('layout-' + lows, 'ctl-layout-' + lows, 'control-layout-' + lows);
      if (sb.dataset) sb.dataset.controlLayout = layout;
    }
  }
  function applyExtraDisplaySettings(s) {
    if (!s || typeof document === 'undefined') return;
    var root = document.documentElement;
    if (root && root.style) {
      root.style.setProperty('--ctl-opacity', String((typeof s.ctlOpacity === 'number') ? s.ctlOpacity : 1));
    }
    var canvas = document.getElementById('game-canvas');
    if (canvas) canvas.style.filter = 'brightness(' + ((typeof s.brightness === 'number') ? s.brightness : 1) + ')';
    document.body.classList.toggle('lefty', !!s.lefty);
    applyControlLayout(s);
    var dlg = document.getElementById('dialogue-box');
    if (dlg) {
      dlg.classList.remove('dlg-size-nho', 'dlg-size-vua', 'dlg-size-lon');
      dlg.classList.add('dlg-size-' + (s.dialogTextSize || 'vua'));
    }
    var clock = document.getElementById('hud-clock');
    if (clock) clock.classList.toggle('hidden', !s.showClock);
  }

  function wireSettingsExtras() {
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    if (!st) return;
    applyExtraDisplaySettings(st.loadSettings());
    var bindRange = function (id, key, valId, fmt) {
      var el = document.getElementById(id);
      if (!el || el.dataset.wired) return;
      el.dataset.wired = '1';
      el.addEventListener('input', function () {
        var patch = {};
        patch[key] = Number(el.value) / 100;
        var merged = st.saveSettings(patch);
        var v = document.getElementById(valId);
        if (v) v.textContent = fmt(Number(el.value));
        applyDisplaySettings(merged);
        applyExtraDisplaySettings(merged);
      });
    };
    bindRange('setting-opacity', 'ctlOpacity', 'setting-opacity-val', function (v) { return v + '%'; });
    bindRange('setting-brightness', 'brightness', 'setting-brightness-val', function (v) { return v + '%'; });
    bindRange('setting-joy-deadzone', 'joyDeadzone', 'setting-joy-deadzone-val', function (v) { return v + '%'; });

    var bindToggle = function (id, key, after) {
      var el = document.getElementById(id);
      if (!el || el.dataset.wired) return;
      el.dataset.wired = '1';
      el.addEventListener('change', function () {
        var patch = {};
        patch[key] = el.checked;
        var merged = st.saveSettings(patch);
        applyExtraDisplaySettings(merged);
        if (after) after(el.checked);
      });
    };
    bindToggle('setting-hide-hat', 'hideHat');
    bindToggle('setting-lefty', 'lefty');
    bindToggle('setting-clock-toggle', 'showClock');
    bindToggle('setting-duck-toggle', 'duckMusic');
    bindToggle('setting-idle-mute', 'idleMute');
    bindToggle('setting-telegraph-toggle', 'showBossTelegraph');
    bindToggle('setting-monster-hp-toggle', 'showMonsterHpText');
    bindToggle('setting-ring-toggle', 'showAggroRing');
    bindToggle('setting-dest-dot-toggle', 'minimapDestDot');
    // P2K đợt sửa tab Thông báo: công tắc kênh thông báo có thật trong game
    bindToggle('setting-toast-toggle', 'showToasts');
    bindToggle('setting-zone-title-toggle', 'showZoneTitle');

    var bindSel = function (id, key, after) {
      var el = document.getElementById(id);
      if (!el || el.dataset.wired) return;
      el.dataset.wired = '1';
      el.addEventListener('change', function () {
        var patch = {};
        patch[key] = el.value;
        var merged = st.saveSettings(patch);
        if (after) after(el.value, merged);
      });
    };
    bindSel('setting-dialog-size', 'dialogTextSize', function () { applyExtraDisplaySettings(st.loadSettings()); });
    bindSel('setting-autopickup-rank', 'autoPickupRank');
    bindSel('setting-fps', 'fpsLimit', function (v) { showToast('Giới hạn khung hình: ' + v + ' FPS'); });
    var camSel = document.getElementById('setting-camera-dist');
    if (camSel && !camSel.dataset.wired) {
      camSel.dataset.wired = '1';
      camSel.addEventListener('change', function () {
        var z = camSel.value === 'gan' ? 1.25 : (camSel.value === 'xa' ? 0.8 : 1.0);
        applyZoom(z);
      });
    }

    var btnGift = document.getElementById('btn-giftcode');
    if (btnGift && !btnGift.dataset.wired) {
      btnGift.dataset.wired = '1';
      btnGift.addEventListener('click', function () {
        var input = document.getElementById('giftcode-input');
        var code = input ? input.value.trim().toUpperCase() : '';
        var gift = GIFTCODES[code];
        if (!gift) { showToast('Mã quà tặng không đúng hoặc đã hết hạn.'); return; }
        if (!player) { showToast('Hãy vào game trước khi đổi quà.'); return; }
        player.usedGiftcodes = player.usedGiftcodes || {};
        if (player.usedGiftcodes[code]) { showToast('Mã này đã được đổi rồi.'); return; }
        // Đợt M2: mã tặng Linh Thạch còn khóa thì từ chối, KHÔNG đánh dấu
        // đã dùng — qua đêm oán linh mới nhận được.
        if (gift.linhThach && typeof window !== 'undefined' && window.GameMoDau &&
            window.GameMoDau.isLinhThachLocked(player)) {
          showToast('Linh Thạch còn khóa — qua đêm oán linh mới nhận được');
          return;
        }
        player.usedGiftcodes[code] = true;
        if (gift.linhThach) player.linhThach = (player.linhThach || 0) + gift.linhThach;
        if (gift.itemId && stateAPI && stateAPI.addItemToBag) stateAPI.addItemToBag(player, gift.itemId, gift.count || 1);
        if (stateAPI) stateAPI.savePlayer(player);
        if (input) input.value = '';
        showToast(gift.msg);
        refreshHUD();
      });
    }

    var btnStats = document.getElementById('btn-open-stats');
    if (btnStats && !btnStats.dataset.wired) {
      btnStats.dataset.wired = '1';
      btnStats.addEventListener('click', function () {
        var sm = document.getElementById('settings-modal');
        if (sm) sm.classList.add('hidden');
        openStatsModal();
      });
    }
    var closeStats = document.getElementById('close-stats-modal');
    if (closeStats) closeStats.addEventListener('click', function () { document.getElementById('stats-modal').classList.add('hidden'); });
    var btnCloseStats = document.getElementById('btn-close-stats');
    if (btnCloseStats) btnCloseStats.addEventListener('click', function () { document.getElementById('stats-modal').classList.add('hidden'); });

    var btnTimer = document.getElementById('btn-set-timer');
    if (btnTimer && !btnTimer.dataset.wired) {
      btnTimer.dataset.wired = '1';
      btnTimer.addEventListener('click', function () {
        var inp = document.getElementById('timer-minutes');
        var mins = Math.max(1, Math.min(600, Number(inp ? inp.value : 25) || 25));
        startPersonalTimer(mins);
        showToast('Đã đặt hẹn giờ ' + mins + ' phút');
      });
    }

    var btnPhoto = document.getElementById('btn-photo-mode');
    if (btnPhoto && !btnPhoto.dataset.wired) {
      btnPhoto.dataset.wired = '1';
      btnPhoto.addEventListener('click', function () {
        var sm = document.getElementById('settings-modal');
        if (sm) sm.classList.add('hidden');
        showToast('Chế độ chụp hình: chạm vào màn hình để hiện lại giao diện');
        setTimeout(function () { document.body.classList.add('photo-mode'); }, 900);
        var off = function () {
          document.body.classList.remove('photo-mode');
          document.removeEventListener('pointerdown', off, true);
        };
        setTimeout(function () { document.addEventListener('pointerdown', off, true); }, 1250);
      });
    }

    var btnExport = document.getElementById('btn-export-settings');
    if (btnExport && !btnExport.dataset.wired) {
      btnExport.dataset.wired = '1';
      btnExport.addEventListener('click', function () {
        var ta = document.getElementById('settings-code');
        if (ta) ta.value = btoa(unescape(encodeURIComponent(JSON.stringify(st.loadSettings()))));
        showToast('Đã xuất mã cấu hình — sao chép và giữ lại để mang sang máy khác');
      });
    }
    var btnImport = document.getElementById('btn-import-settings');
    if (btnImport && !btnImport.dataset.wired) {
      btnImport.dataset.wired = '1';
      btnImport.addEventListener('click', function () {
        var ta = document.getElementById('settings-code');
        try {
          var obj = JSON.parse(decodeURIComponent(escape(atob((ta ? ta.value : '').trim()))));
          var merged = st.saveSettings(obj);
          applyAudioSettings(merged);
          applyDisplaySettings(merged);
          applyExtraDisplaySettings(merged);
          refreshSettingsControls();
          showToast('Đã nhập cấu hình cài đặt thành công');
        } catch (e) {
          showToast('Mã cấu hình không hợp lệ');
        }
      });
    }

    var btnReset = document.getElementById('btn-reset-settings');
    if (btnReset && !btnReset.dataset.wired) {
      btnReset.dataset.wired = '1';
      btnReset.addEventListener('click', function () {
        if (!btnReset.dataset.armed) {
          btnReset.dataset.armed = '1';
          btnReset.textContent = 'Chắc chắn khôi phục mặc định?';
          setTimeout(function () { btnReset.dataset.armed = ''; btnReset.textContent = 'Khôi phục mặc định'; }, 3000);
          return;
        }
        btnReset.dataset.armed = '';
        btnReset.textContent = 'Khôi phục mặc định';
        var fresh = st.saveSettings(st.defaultSettings ? st.defaultSettings() : {});
        applyAudioSettings(fresh);
        applyDisplaySettings(fresh);
        applyExtraDisplaySettings(fresh);
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.setUserZoom) window.GameEngine.setUserZoom(1.0);
        refreshSettingsControls();
        showToast('Đã khôi phục cài đặt mặc định');
      });
    }

    var btnSwitch = document.getElementById('btn-switch-char');
    if (btnSwitch && !btnSwitch.dataset.wired) {
      btnSwitch.dataset.wired = '1';
      btnSwitch.addEventListener('click', function () {
        try {
          var prefix = (stateAPI && stateAPI.STORAGE_PREFIX) ? stateAPI.STORAGE_PREFIX : 'nguhanh_';
          if (window.localStorage) window.localStorage.removeItem(prefix + 'active_char');
        } catch (e) {}
        window.location.reload();
      });
    }

    var btnSort = document.getElementById('btn-sort-bag');
    if (btnSort && !btnSort.dataset.wired) {
      btnSort.dataset.wired = '1';
      btnSort.addEventListener('click', function () { sortBag(); });
    }
  }

  function getThienTuUiAPI() {
    return (typeof window !== 'undefined' && window.GameThienTu) ? window.GameThienTu : null;
  }

  /**
   * ĐỢT P2A — bảng nhân vật: mật độ linh khí NƠI ĐANG ĐỨNG, tốc độ thổ nạp
   * THẬT (tu vi/phút), nguồn tu vi từng đường bấm được, sơ đồ 8 kinh mạch.
   * Số đọc từ js/thien-tu.js + engine, không chép cứng con số nào.
   */
  function renderStatsThienTu() {
    var tt = getThienTuUiAPI();
    if (!tt || !player) return;
    tt.ensureState(player);

    var eng = (typeof window !== 'undefined') ? window.GameEngine : null;
    var mapId = (eng && eng.getCurrentMapId) ? eng.getCurrentMapId() : null;
    var map = null;
    if (mapId && typeof window !== 'undefined' && window.GameMapData && window.GameMapData.getMap) {
      map = window.GameMapData.getMap(mapId);
    }

    // "Đang đứng trên linh nhãn?" — đo bằng đúng bán kính tương tác của điểm
    var atLinhNhan = false;
    if (map && map.interactables) {
      for (var i = 0; i < map.interactables.length; i++) {
        var it = map.interactables[i];
        if (it && it.linhNhan && Math.hypot(player.x - it.x, player.y - it.y) <= (it.radius || 48)) {
          atLinhNhan = true;
          break;
        }
      }
    }

    var rate = tt.tuRatePerMin(player, mapId, atLinhNhan);
    // Đợt ƯU TIÊN (sửa buff 2026-11-23): tốc độ HIỆU DỤNG — engine landRate
    // đã nhân +25% khi đang đứng trong khu phong của mình (số tạm). Dùng
    // landRate khi có để số hiển thị khớp số cộng thật; không có thì giữ
    // tốc độ nền P2A như cũ.
    var engRate = (eng && eng.thienTu && eng.thienTu.landRate) ? eng.thienTu.landRate(atLinhNhan) : null;
    if (engRate) rate = engRate;
    var med = (eng && eng.thienTu && eng.thienTu.getMeditation) ? eng.thienTu.getMeditation() : null;
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };

    set('stats-land-name', rate.landName
      ? (rate.landName + ' · linh khí ' + rate.elemName + ' (' + rate.tierName +
        (atLinhNhan ? ' · linh nhãn ×' + tt.P2A_CONST.LINH_NHAN_MULT : '') + ')')
      : 'Chưa gán linh khí cho map này');
    set('stats-tu-speed', rate.perMin > 0
      ? ((Math.round(rate.perMin * 10) / 10) + ' tu vi ' + rate.elemName + '/phút' + (rate.peakBuff ? ' (thiền trong khu phong +25% — số tạm)' : ''))
      : ('0 (đất khác hệ ' + tt.ELEM_NAMES[tt.playerElement(player)] + ')'));

    var note;
    if (med) {
      note = 'Đang thiền ' + Math.round(med.seconds) + 's — hồi linh lực ×' +
        tt.P2A_CONST.MEDITATE_REGEN_MULT + ' (bấm di chuyển/đánh để đứng dậy).';
      if (med.peakBuff) note += ' Thiền trong khu phong: +25% tu vi (số tạm, chờ Bui chốt).';
    } else {
      note = 'Chưa thiền — bấm Đả Tọa hoặc Linh Nhãn để hồi linh lực ×' +
        tt.P2A_CONST.MEDITATE_REGEN_MULT + (rate.perMin > 0 ? ' và thổ nạp tu vi.' : '.');
      if (rate.peakBuff) note += ' Đang đứng trong khu phong của mình: thiền ở đây +25% tu vi (số tạm).';
    }
    if (tt.isFatigued(player)) {
      note += ' Đang mệt sau tẩu hỏa: hồi linh lực ×' + tt.P2A_CONST.FATIGUE_REGEN_MULT + '.';
    }
    set('stats-thien-tu-note', note);

    // 5 đường tu vi: số thật + bấm mở nguồn (chỉ chữ mô tả nguồn có thật trong bản)
    var wrap = document.getElementById('stats-path-rows');
    if (wrap) {
      wrap.innerHTML = '';
      var elems = ['kim', 'moc', 'thuy', 'hoa', 'tho'];
      for (var e = 0; e < elems.length; e++) {
        (function (elem) {
          var tuVi = (player.paths && player.paths[elem] && player.paths[elem].tuVi) || 0;
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'stats-path-row';
          var left = document.createElement('span');
          left.textContent = tt.ELEM_NAMES[elem] + ': ' + tuVi + ' tu vi' +
            (rate.elem === elem ? ' · đất đang đứng' : '');
          var right = document.createElement('span');
          right.textContent = 'nguồn ▾';
          btn.appendChild(left);
          btn.appendChild(right);
          var detail = document.createElement('div');
          detail.className = 'stats-path-detail hidden';
          detail.textContent = tt.PATH_SOURCE_TEXT[elem];
          btn.addEventListener('click', function () { detail.classList.toggle('hidden'); });
          wrap.appendChild(btn);
          wrap.appendChild(detail);
        })(elems[e]);
      }
    }

    // Sơ đồ 8 kinh mạch — ô sáng = đã thông
    var list = tt.meridianList(player);
    var grid = document.getElementById('stats-meridians');
    var openCount = 0;
    if (grid) {
      grid.innerHTML = '';
      for (var m = 0; m < list.length; m++) {
        var cell = document.createElement('div');
        cell.className = 'meridian-cell' + (list[m].open ? ' open' : '');
        cell.textContent = String(m + 1);
        cell.title = list[m].label + ' — ' +
          (list[m].open ? 'đã thông' : ('chưa thông: ' + list[m].condText));
        grid.appendChild(cell);
        if (list[m].open) openCount++;
      }
    }
    set('stats-meridian-count', openCount + '/' + list.length);
    set('stats-meridian-bonus', '+' + tt.meridianLinhLucBonus(player) + ' linh lực tối đa · +' +
      tt.meridianRegenPerSec(player).toFixed(1) + ' linh lực/giây (mở bằng mốc cảnh giới hoặc nhiệm vụ tông môn).');
  }

  function openStatsModal() {
    var modal = document.getElementById('stats-modal');
    if (!modal || !player) return;
    var s = player.stats || {};
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };
    var mins = Math.floor((s.playSec || 0) / 60);
    set('stats-playtime', mins >= 60 ? (Math.floor(mins / 60) + ' giờ ' + (mins % 60) + ' phút') : (mins + ' phút'));
    set('stats-kills', s.kills || 0);
    set('stats-bosses', s.bossKills || 0);
    set('stats-harvests', s.harvests || 0);
    set('stats-refines', s.refines || 0);
    // Đợt P2B: dòng trạng thái trọng thương (không thêm nút HUD mới).
    var p2bApi = (typeof window !== 'undefined') ? window.GameP2B : null;
    var woundRow = document.getElementById('stats-wound-row');
    var woundVal = document.getElementById('stats-wound');
    if (woundRow && woundVal) {
      var wInfo = (p2bApi && player) ? p2bApi.woundInfo(player, Date.now()) : null;
      if (wInfo && wInfo.stacks > 0) {
        woundRow.style.display = '';
        woundVal.textContent = 'Trọng thương ' + wInfo.stacks + ' tầng (-' + Math.round(wInfo.penalty * 100) +
          '% công/thủ/bạo kích/hồi phục, còn ' + Math.max(1, Math.ceil(wInfo.remainingSec / 60)) + ' phút)';
      } else {
        woundRow.style.display = 'none';
      }
    }
    renderStatsThienTu();
    modal.classList.remove('hidden');
  }

  function sortBag(targetPlayer) {
    var p = targetPlayer || player;
    if (!p || !p.bag) return;
    var defs = (typeof itemDefs === 'function') ? itemDefs() : ((typeof monstersAPI !== 'undefined' && monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS : {});
    var rank = { legend: 5, epic: 4, rare: 3, good: 2, common: 1 };
    var slots = (typeof currentBagSlots === 'function' && !targetPlayer) ? currentBagSlots() : (p.bag && p.bag.slots ? p.bag.slots : []);
    if (!slots || !Array.isArray(slots)) return;

    // Gộp chồng theo cặp (itemId, herbQuality)
    var merged = {};
    var order = [];
    var containerItems = [];
    var hqAPI = (typeof window !== 'undefined' && window.GameHerbQuality) ? window.GameHerbQuality : (typeof require === 'function' ? (function () { try { return require('./herb-quality.js'); } catch (e) { return null; } })() : null);

    for (var i = 0; i < slots.length; i++) {
      var sd = slots[i];
      if (!sd) continue;
      // Bảo toàn vật chứa con nếu có
      if (tuiKhoAPI && tuiKhoAPI.isContainerItem && tuiKhoAPI.isContainerItem(sd)) {
        containerItems.push(sd);
        continue;
      }
      if (!sd.itemId) continue;

      var hasQuality = (sd.herbQuality !== undefined && sd.herbQuality !== null);
      var qVal = hasQuality ? Math.max(0, Math.min(3, Math.floor(Number(sd.herbQuality) || 0))) : undefined;
      var key = hasQuality ? (sd.itemId + '__hq_' + qVal) : sd.itemId;

      if (merged[key]) {
        merged[key].count += (sd.count || 1);
        if (sd.starred) merged[key].starred = true;
        if (sd.locked) merged[key].locked = true;
      } else {
        var entry = { itemId: sd.itemId, count: sd.count || 1 };
        if (hasQuality) {
          entry.herbQuality = qVal;
          if (sd.herbQualityName) {
            entry.herbQualityName = sd.herbQualityName;
          } else if (hqAPI && hqAPI.getQualityLabel) {
            entry.herbQualityName = hqAPI.getQualityLabel(qVal);
          } else {
            entry.herbQualityName = ['Hạ phẩm', 'Trung phẩm', 'Thượng phẩm', 'Cực phẩm'][qVal] || 'Trung phẩm';
          }
        }
        if (sd.starred) entry.starred = true;
        if (sd.locked) entry.locked = true;
        merged[key] = entry;
        order.push(key);
      }
    }

    var arr = order.map(function (k) { return merged[k]; });
    arr.sort(function (a, b) {
      var da = defs[a.itemId] || {};
      var db = defs[b.itemId] || {};
      var ra = rank[da.quality] || 0;
      var rb = rank[db.quality] || 0;
      if (rb !== ra) return rb - ra;
      var cmpType = String(da.type || '').localeCompare(String(db.type || ''));
      if (cmpType !== 0) return cmpType;
      if (a.itemId !== b.itemId) return String(a.itemId).localeCompare(String(db.itemId));
      var qa = (a.herbQuality !== undefined && a.herbQuality !== null) ? Number(a.herbQuality) : -1;
      var qb = (b.herbQuality !== undefined && b.herbQuality !== null) ? Number(b.herbQuality) : -1;
      return qb - qa;
    });

    var finalArr = containerItems.concat(arr);
    for (var j = 0; j < slots.length; j++) {
      slots[j] = finalArr[j] || null;
    }
    p.bagLocks = {};
    selectedBagSlot = null;
    if (stateAPI && stateAPI.savePlayer) stateAPI.savePlayer(p);
    if (typeof renderBagGrid === 'function' && !targetPlayer) renderBagGrid();
    if (typeof showToast === 'function') showToast('Đã sắp xếp túi đồ');
  }

  function startPersonalTimer(mins) {
    var chip = document.getElementById('hud-timer');
    personalTimer.endAt = Date.now() + mins * 60000;
    if (personalTimer.interval) clearInterval(personalTimer.interval);
    var tick = function () {
      var left = Math.max(0, Math.round((personalTimer.endAt - Date.now()) / 1000));
      if (chip) {
        chip.classList.remove('hidden');
        var mm = Math.floor(left / 60);
        var ss = left % 60;
        chip.textContent = 'Hẹn giờ: ' + mm + ':' + (ss < 10 ? '0' : '') + ss;
      }
      if (left <= 0) {
        clearInterval(personalTimer.interval);
        personalTimer.interval = null;
        if (chip) chip.classList.add('hidden');
        showToast('Hẹn giờ cá nhân đã tới!');
        if (audioAPI) audioAPI.playChime();
      }
    };
    tick();
    personalTimer.interval = setInterval(tick, 1000);
  }

  /* Đợt PHONECTRL: trước đây chỉ nối nút "–" trong đầu bảng (getElementById
     trả về nút đầu tiên mang id trùng), nút NV ngoài HUD bấm không có tác
     dụng gì. Nay nối CẢ HAI nút, đồng bộ trạng thái nhìn thấy được + toast. */
  function wireQuestToggle() {
    var panel = document.getElementById('quest-panel');
    var headerBtn = document.getElementById('btn-toggle-quest');
    var hudBtn = document.getElementById('btn-toggle-quest-hud');
    if (!panel || (!headerBtn && !hudBtn)) return;
    var sync = function () {
      var collapsed = panel.classList.contains('collapsed');
      if (hudBtn) {
        hudBtn.classList.toggle('is-collapsed', collapsed);
        hudBtn.setAttribute('aria-label', collapsed ? 'Mở bảng nhiệm vụ' : 'Thu gọn bảng nhiệm vụ');
      }
      if (headerBtn) headerBtn.textContent = collapsed ? '+' : '–';
    };
    var toggle = function (e) {
      if (e) e.stopPropagation();
      panel.classList.toggle('collapsed');
      sync();
      if (typeof showToast === 'function') {
        showToast(panel.classList.contains('collapsed') ? 'Đã thu gọn bảng nhiệm vụ' : 'Đã mở bảng nhiệm vụ');
      }
    };
    [headerBtn, hudBtn].forEach(function (btn) {
      if (!btn || btn.dataset.wired) return;
      btn.dataset.wired = '1';
      btn.addEventListener('click', toggle);
    });
    sync();
  }

  function startClockAndIdleWatch() {
    var bump = function () {
      idleState.lastActive = Date.now();
      if (idleState.mutedByIdle) {
        idleState.mutedByIdle = false;
        var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
        if (st) applyAudioSettings(st.loadSettings());
      }
    };
    window.addEventListener('pointerdown', bump, { passive: true });
    window.addEventListener('keydown', bump);
    setInterval(function () {
      var clock = document.getElementById('hud-clock');
      var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
      var s = st ? st.loadSettings() : null;
      if (clock && s && s.showClock) {
        var d = new Date();
        var hh = d.getHours();
        var mm = d.getMinutes();
        clock.textContent = (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
      }
      if (s && s.idleMute && !idleState.mutedByIdle && Date.now() - idleState.lastActive > 5 * 60000) {
        idleState.mutedByIdle = true;
        if (audioAPI) { audioAPI.setMusicVolume(0); audioAPI.setSfxVolume(0); }
        if (typeof window !== 'undefined' && window.GameMusic) window.GameMusic.setMuted(true);
        if (typeof window !== 'undefined' && window.GameVoice) window.GameVoice.setMuted(true);
      }
    }, 5000);
  }

  // ---------- ĐỢT 6: ZOOM CAMERA BẰNG NÚT (mục 10) ----------
  function currentZoom() {
    if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.getUserZoom) {
      return window.GameEngine.getUserZoom();
    }
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    var s = st ? st.loadSettings() : null;
    return (s && typeof s.zoom === 'number') ? s.zoom : 1.0;
  }

  function applyZoom(z) {
    var nz = Math.max(0.5, Math.min(1.5, Math.round(z * 100) / 100)); // ZOOMWIDE: mức thu nhỏ tối thiểu 0.75 -> 0.5
    if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.setUserZoom) {
      nz = window.GameEngine.setUserZoom(nz);
    }
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    if (st) st.saveSettings({ zoom: nz, display: { zoom: nz } });
    var valEl = document.getElementById('setting-zoom-val');
    if (valEl) valEl.textContent = Math.round(nz * 100) + '%';
    return nz;
  }

  function stepZoom(dir) {
    var z = applyZoom(currentZoom() + (dir > 0 ? 0.15 : -0.15));
    showToast('Thu phóng camera: ' + Math.round(z * 100) + '%');
  }

  function wireZoomControls() {
    var bindStep = function (id, dir) {
      var el = document.getElementById(id);
      if (!el || el.dataset.wired) return;
      el.dataset.wired = '1';
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        if (audioAPI) audioAPI.playClick();
        stepZoom(dir);
      });
    };
    bindStep('btn-zoom-in', 1);
    bindStep('btn-zoom-out', -1);
    bindStep('setting-btn-zoom-in', 1);
    bindStep('setting-btn-zoom-out', -1);
    var valEl = document.getElementById('setting-zoom-val');
    if (valEl) valEl.textContent = Math.round(currentZoom() * 100) + '%';
  }

  // ---------- ĐỢT 6: KHÓA ZOOM BẰNG CỬ CHỈ (mục 10a) ----------
  function lockGestureZoom() {
    var gc = document.getElementById('game-container') || document.body;
    if (!gc || gc.dataset.zoomLocked) return;
    gc.dataset.zoomLocked = '1';
    var prevent = function (e) { e.preventDefault(); };
    gc.addEventListener('gesturestart', prevent, { passive: false });
    gc.addEventListener('gesturechange', prevent, { passive: false });
    gc.addEventListener('gestureend', prevent, { passive: false });
    gc.addEventListener('dblclick', prevent, { passive: false });
    gc.addEventListener('wheel', function (e) { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  }

  // ---------- ĐỢT 6: CẦN GẬY ĐIỀU KHIỂN THẬT + 2 CHẾ ĐỘ (mục 15/16) ----------
  var joyRuntime = { active: false, pointerId: null, cx: 0, cy: 0, floating: false };

  function joystickMode() {
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    var s = st ? st.loadSettings() : null;
    return (s && s.joystickMode === 'linh_hoat') ? 'linh_hoat' : 'co_dinh';
  }

  function joySetVector(dx, dy) {
    var mag = Math.hypot(dx, dy);
    var dzNow = 0.15;
    try {
      var stDz = stateAPI ? stateAPI.loadSettings() : null;
      if (stDz && typeof stDz.joyDeadzone === 'number') dzNow = stDz.joyDeadzone;
    } catch (e) {}
    if (mag < dzNow) { dx = 0; dy = 0; }
    else if (mag > 1) { dx /= mag; dy /= mag; }
    if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.setJoystickVector) {
      window.GameEngine.setJoystickVector(dx, dy);
    }
  }

  function joyMoveStick(dxPx, dyPx) {
    var stick = document.getElementById('joystick-stick');
    if (stick) stick.style.transform = 'translate(' + dxPx + 'px, ' + dyPx + 'px)';
  }

  function joyStart(cx, cy, pointerId, floating) {
    joyRuntime.active = true;
    joyRuntime.pointerId = pointerId;
    joyRuntime.cx = cx;
    joyRuntime.cy = cy;
    joyRuntime.floating = !!floating;
    if (typeof window !== 'undefined' && window.GameEngine) {
      if (window.GameEngine.cancelAutoPath) window.GameEngine.cancelAutoPath();
      if (window.GameEngine.cancelTravel) window.GameEngine.cancelTravel();
    }
  }

  function joyDrag(clientX, clientY) {
    if (!joyRuntime.active) return;
    var maxR = 42;
    var dx = clientX - joyRuntime.cx;
    var dy = clientY - joyRuntime.cy;
    var d = Math.hypot(dx, dy);
    var sx = dx, sy = dy;
    if (d > maxR) { sx = dx / d * maxR; sy = dy / d * maxR; }
    joyMoveStick(sx, sy);
    joySetVector(dx / maxR, dy / maxR);
  }

  function joyEnd() {
    if (!joyRuntime.active) return;
    joyRuntime.active = false;
    joyRuntime.pointerId = null;
    joyMoveStick(0, 0);
    joySetVector(0, 0);
    if (joyRuntime.floating) {
      var zone = document.getElementById('joystick-zone');
      if (zone) { zone.style.left = ''; zone.style.top = ''; zone.style.bottom = ''; zone.style.right = ''; }
      joyRuntime.floating = false;
    }
  }

  function initJoystick() {
    var zone = document.getElementById('joystick-zone');
    var base = document.getElementById('joystick-base');
    if (!zone || zone.dataset.joyWired) return;
    zone.dataset.joyWired = '1';

    zone.addEventListener('pointerdown', function (e) {
      if (joyRuntime.active) return;
      // ZOOM-PHONE: không khởi động cần gậy giữa lúc đang pinch 2 ngón.
      if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.isPinching && window.GameEngine.isPinching()) return;
      e.preventDefault();
      e.stopPropagation();
      var rect = (base || zone).getBoundingClientRect();
      joyStart(rect.left + rect.width / 2, rect.top + rect.height / 2, e.pointerId, false);
      try { zone.setPointerCapture(e.pointerId); } catch (err) {}
      joyDrag(e.clientX, e.clientY);
    });
    zone.addEventListener('pointermove', function (e) {
      if (joyRuntime.active && e.pointerId === joyRuntime.pointerId && !joyRuntime.floating) joyDrag(e.clientX, e.clientY);
    });
    var endH = function (e) {
      if (e.pointerId === joyRuntime.pointerId && !joyRuntime.floating) joyEnd();
    };
    zone.addEventListener('pointerup', endH);
    zone.addEventListener('pointercancel', endH);

    // Chế độ linh hoạt: chạm nửa dưới-trái vùng chơi (lên canvas) thì cần gậy xuất hiện tại điểm chạm
    var gc = document.getElementById('game-container');
    var canvas = document.getElementById('game-canvas');
    if (gc && canvas) {
      gc.addEventListener('pointerdown', function (e) {
        if (joystickMode() !== 'linh_hoat') return;
        // ZOOM-PHONE: không khởi động cần gậy nổi giữa lúc đang pinch 2 ngón.
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.isPinching && window.GameEngine.isPinching()) return;
        if (e.target !== canvas) return;
        if (joyRuntime.active) return;
        var w = window.innerWidth || 1;
        var h = window.innerHeight || 1;
        if (e.clientX > w * 0.45 || e.clientY < h * 0.45) return;
        zone.style.left = (e.clientX - 65) + 'px';
        zone.style.top = (e.clientY - 65) + 'px';
        zone.style.bottom = 'auto';
        zone.style.right = 'auto';
        joyStart(e.clientX, e.clientY, e.pointerId, true);
        joyDrag(e.clientX, e.clientY);
      });
      window.addEventListener('pointermove', function (e) {
        if (joyRuntime.active && joyRuntime.floating && e.pointerId === joyRuntime.pointerId) joyDrag(e.clientX, e.clientY);
      });
      window.addEventListener('pointerup', function (e) {
        if (joyRuntime.floating && e.pointerId === joyRuntime.pointerId) joyEnd();
      });
      window.addEventListener('pointercancel', function (e) {
        if (joyRuntime.floating && e.pointerId === joyRuntime.pointerId) joyEnd();
      });
    }
  }

  // ---------- ĐỢT 6: MỞ LẠI HƯỚNG DẪN + XÓA NHÂN VẬT (mục 15/16) + XEM LẠI MỞ ĐẦU ----------
  function wireTutorialAndDelete() {
    var btnReplayIntro = document.getElementById('btn-replay-intro');
    if (btnReplayIntro && !btnReplayIntro.dataset.wired) {
      btnReplayIntro.dataset.wired = '1';
      btnReplayIntro.addEventListener('click', function () {
        var sm = document.getElementById('settings-modal');
        if (sm) sm.classList.add('hidden');
        if (typeof window !== 'undefined' && window.GameIntro) {
          window.GameIntro.startIntro(player, function () {}, true);
        }
      });
    }

    var btnTut = document.getElementById('btn-restart-tutorial');
    if (btnTut && !btnTut.dataset.wired) {
      btnTut.dataset.wired = '1';
      btnTut.addEventListener('click', function () {
        var sm = document.getElementById('settings-modal');
        if (sm) sm.classList.add('hidden');
        if (typeof window !== 'undefined' && window.GameTutorial && window.GameTutorial.restartTutorial) {
          window.GameTutorial.restartTutorial();
          showToast('Đã mở lại hướng dẫn tân thủ');
        }
      });
    }
    var btnDel = document.getElementById('btn-delete-char');
    var confirmModal = document.getElementById('confirm-delete-modal');
    if (btnDel && confirmModal && !btnDel.dataset.wired) {
      btnDel.dataset.wired = '1';
      btnDel.addEventListener('click', function () { confirmModal.classList.remove('hidden'); });
      var btnCancel = document.getElementById('btn-cancel-delete');
      if (btnCancel) btnCancel.addEventListener('click', function () { confirmModal.classList.add('hidden'); });
      var btnConfirm = document.getElementById('btn-confirm-delete');
      if (btnConfirm) {
        btnConfirm.addEventListener('click', function () {
          try {
            var prefix = (stateAPI && stateAPI.STORAGE_PREFIX) ? stateAPI.STORAGE_PREFIX : 'nguhanh_';
            var name = player ? player.name : null;
            if (name && window.localStorage) {
              window.localStorage.removeItem(prefix + 'char_' + name);
              var listRaw = window.localStorage.getItem(prefix + 'chars');
              if (listRaw) {
                var list = JSON.parse(listRaw);
                if (Array.isArray(list)) {
                  list = list.filter(function (n) { return n !== name; });
                  window.localStorage.setItem(prefix + 'chars', JSON.stringify(list));
                }
              }
              if (window.localStorage.getItem(prefix + 'active_char') === name) {
                window.localStorage.removeItem(prefix + 'active_char');
              }
            }
          } catch (err) {}
          window.location.reload();
        });
      }
    }
  }

  function openBagModal() {
    if (audioAPI) audioAPI.playClick();
    var bagModal = document.getElementById('bag-modal');
    if (!bagModal) return;
    if (!tuiKhoAPI && typeof window !== 'undefined') tuiKhoAPI = window.GameTuiKho;
    if (player && tuiKhoAPI && tuiKhoAPI.ensureState) tuiKhoAPI.ensureState(player);
    if (!selectedBagContainerId && player && player.tuiKho) selectedBagContainerId = player.tuiKho.defaultContainerId;
    renderBagGrid();
    bagModal.classList.remove('hidden');
    // Gộp E1+E2+E3+N2: bỏ lệnh gọi wireBagContainerControls (hàm không tồn tại,
    // renderBagGrid đã dựng và nối thanh vật chứa/tab/tìm kiếm/kho).
    renderQuickSlots();
  }

  function closeBagModal() {
    if (audioAPI) audioAPI.playClick();
    var bagModal = document.getElementById('bag-modal');
    if (bagModal) bagModal.classList.add('hidden');
  }

  function currentBagContainer() {
    if (!tuiKhoAPI && typeof window !== 'undefined') tuiKhoAPI = window.GameTuiKho;
    if (!player || !tuiKhoAPI) return null;
    tuiKhoAPI.ensureState(player);
    if (!selectedBagContainerId || !tuiKhoAPI.getContainer(player, selectedBagContainerId)) {
      selectedBagContainerId = player.tuiKho.defaultContainerId;
    }
    return tuiKhoAPI.getContainer(player, selectedBagContainerId);
  }

  function currentBagSlots() {
    var c = currentBagContainer();
    return c ? c.slots : (player && player.bag ? player.bag.slots : []);
  }

  function renderQuickSlots() {
    if (!player) return;
    if (!tuiKhoAPI && typeof window !== 'undefined') tuiKhoAPI = window.GameTuiKho;
    if (tuiKhoAPI && tuiKhoAPI.ensureState) tuiKhoAPI.ensureState(player);
    var qs = (tuiKhoAPI && tuiKhoAPI.getQuickSlots) ? tuiKhoAPI.getQuickSlots(player) : [];
    var defs = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS : {};
    var els = document.querySelectorAll('.quick-slot');
    for (var i = 0; i < els.length; i++) {
      (function (el, idx) {
        el.innerHTML = '';
        var label = document.createElement('span');
        label.textContent = String(idx + 1);
        el.appendChild(label);
        var q = qs[idx];
        if (q && tuiKhoAPI.getContainer) {
          var c = tuiKhoAPI.getContainer(player, q.containerId);
          var s = c ? c.slots[q.slotIndex] : null;
          if (s && s.itemId) {
            var def = defs[s.itemId];
            if (def) {
              var icon = document.createElement('div');
              icon.className = 'quick-slot-icon';
              icon.style.backgroundImage = "url('assets/art/icons-sheet.png')";
              // Đợt UIKIT-INTEGRATE (quyết định 5): ô dùng nhanh 56px, icon 32px
              // (ô 32px của sheet, trước đây 24px trong ô 32px).
              icon.style.backgroundPosition = (-(def.iconCol || 0) * 32) + 'px ' + (-(def.iconRow || 0) * 32) + 'px';
              icon.style.backgroundSize = '192px 256px';
              icon.style.width = '32px';
              icon.style.height = '32px';
              el.appendChild(icon);
            }
            el.title = (def ? def.name : s.itemId) + ' x' + (s.count || 1);
          } else if (tuiKhoAPI.clearQuickSlot) {
            tuiKhoAPI.clearQuickSlot(player, idx);
          }
        }
      })(els[i], i);
    }
  }

  function wireQuickSlots() {
    var els = document.querySelectorAll('.quick-slot');
    for (var i = 0; i < els.length; i++) {
      (function (el, idx) {
        if (el.dataset.wired) return;
        el.dataset.wired = '1';
        el.addEventListener('click', function () {
          if (!player || !tuiKhoAPI) return;
          var qs = tuiKhoAPI.getQuickSlots(player);
          var q = qs[idx];
          if (!q) { showToast('Ô dùng nhanh trống'); return; }
          var c = tuiKhoAPI.getContainer(player, q.containerId);
          var s = c ? c.slots[q.slotIndex] : null;
          if (!s || !s.itemId) { tuiKhoAPI.clearQuickSlot(player, idx); renderQuickSlots(); return; }
          var itemId = s.itemId;
          if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.useItem) {
            var res = window.GameEngine.useItem(itemId);
            if (res && res.msg) showToast(res.msg);
          }
          var c2 = tuiKhoAPI.getContainer(player, q.containerId);
          var s2 = c2 ? c2.slots[q.slotIndex] : null;
          if (!s2 || !s2.itemId) tuiKhoAPI.clearQuickSlot(player, idx);
          renderQuickSlots();
          if (stateAPI && stateAPI.savePlayer) stateAPI.savePlayer(player);
          if (typeof window !== 'undefined' && window.GameUI && window.GameUI.refreshHUD) window.GameUI.refreshHUD();
        });
      })(els[i], i);
    }
  }

  function renderBagGrid() {
    var gridEl = document.getElementById('bag-grid');
    var ltVal = document.getElementById('bag-linh-thach-val');
    if (ltVal && player) {
      // Đợt M2: Linh Thạch còn khóa thì bảng túi hiện "Khóa", không hiện số.
      var mdBag = (typeof window !== 'undefined') ? window.GameMoDau : null;
      ltVal.textContent = (mdBag && mdBag.isLinhThachLocked(player)) ? 'Khóa' : (player.linhThach || 0);
    }
    if (!gridEl || !player) return;
    if (!tuiKhoAPI && typeof window !== 'undefined') tuiKhoAPI = window.GameTuiKho;
    if (tuiKhoAPI && tuiKhoAPI.ensureState) tuiKhoAPI.ensureState(player);

    var container = currentBagContainer();
    if (!container) {
      if (!player.bag) player.bag = { slots: new Array(48).fill(null) };
      while (player.bag.slots.length < 48) player.bag.slots.push(null);
      container = { slots: player.bag.slots, id: null };
    }

    // breadcrumb + container bar
    renderBagContainerBar();
    renderBagBreadcrumb();
    renderBagTabs();
    renderBagStorageActions();

    updateBagSlotUsage(container);

    gridEl.innerHTML = '';
    var defs = monstersAPI ? monstersAPI.ITEM_DEFS : {};
    var slots = container.slots || [];

    for (var i = 0; i < slots.length; i++) {
      (function (slotIndex) {
        var slotData = slots[slotIndex];
        var slotDiv = document.createElement('div');
        slotDiv.className = 'bag-slot';
        if (selectedBagSlot === slotIndex && selectedBagContainerId === container.id) slotDiv.classList.add('selected');

        // container item (vật chứa con)
        var isContainer = !!(tuiKhoAPI && tuiKhoAPI.isContainerItem && tuiKhoAPI.isContainerItem(slotData));
        // BAGDESIGN 2026-12-26: class trạng thái/loại/phẩm cho ô ngọc +
        // đá quý góc + viền phẩm trong css/style.css.
        slotDiv.classList.add((isContainer || (slotData && slotData.itemId)) ? 'filled' : 'empty');
        if (isContainer) {
          var child = tuiKhoAPI.getContainer(player, slotData.containerId);
          slotDiv.classList.add('bag-slot-container');
          slotDiv.setAttribute('aria-label', child ? child.name : 'Vật chứa');
          var nameSpan = document.createElement('span');
          nameSpan.className = 'bag-slot-container-name';
          nameSpan.textContent = child ? (child.name + ' (' + child.capacity + ')') : 'Vật chứa';
          slotDiv.appendChild(nameSpan);
        } else if (slotData && slotData.itemId) {
          var def = defs[slotData.itemId] || { name: slotData.itemId, iconCol: 0, iconRow: 0 };
          slotDiv.classList.add('type-' + (def.type || 'material'));
          if (def.quality) slotDiv.classList.add('quality-' + def.quality);
          slotDiv.title = def.name + (slotData.count > 1 ? ' ×' + slotData.count : '');
          slotDiv.setAttribute('aria-label', def.name);
          // P2B: vật phẩm chưa có sprite (Bùa Hộ Mệnh) -> để trống ô, không emoji.
          if (!def.hideIcon) {
            var iconDiv = document.createElement('div');
            iconDiv.className = 'bag-slot-icon';
            var posX = -(def.iconCol || 0) * 32;
            var posY = -(def.iconRow || 0) * 32;
            iconDiv.style.backgroundPosition = posX + 'px ' + posY + 'px';
            slotDiv.appendChild(iconDiv);
          }

          if (slotData.herbQuality !== undefined) { var qSpan = document.createElement('span'); qSpan.className = 'bag-slot-quality'; qSpan.textContent = (window.GameHerbQuality && window.GameHerbQuality.getQualityShortLabel) ? window.GameHerbQuality.getQualityShortLabel(slotData.herbQuality) : ['Hạ','Trung','Thượng','Cực'][slotData.herbQuality]; qSpan.style.borderColor = ['#8b8b8b','#4f9d69','#4f83c4','#b07ad6'][slotData.herbQuality] || '#8b8b8b'; slotDiv.appendChild(qSpan); }

          if (slotData.count > 1) {
            var countSpan = document.createElement('span');
            countSpan.className = 'bag-slot-count';
            countSpan.textContent = slotData.count;
            slotDiv.appendChild(countSpan);
          }
          if (slotData.starred) {
            var starSpan = document.createElement('span');
            starSpan.className = 'bag-slot-star';
            starSpan.textContent = '★';
            slotDiv.appendChild(starSpan);
          }
          if (slotData.locked || (player.bagLocks && player.bagLocks[slotIndex])) {
            var lockSpan = document.createElement('span');
            lockSpan.className = 'bag-slot-lock';
            lockSpan.textContent = 'KHÓA';
            slotDiv.appendChild(lockSpan);
          }
          // Đợt N1FIX (§8.6): chip dữ liệu N1 của đồ rèn (+N tinh luyện hoặc
          // phẩm ngắn) + viền nhuốm màu phẩm. Không đổi kích thước ô/lưới.
          if (def.type === 'gear') {
            var chipTxt = n1ChipText(slotData);
            if (chipTxt) {
              var n1Span = document.createElement('span');
              n1Span.className = 'bag-slot-n1';
              n1Span.textContent = chipTxt;
              slotDiv.appendChild(n1Span);
            }
            var n1d = describeN1SlotSafe(slotData);
            if (n1d && n1d.quality) slotDiv.classList.add('n1-q-' + n1d.quality);
          }
        } else {
          slotDiv.setAttribute('aria-label', 'Ô trống');
        }

        // tab/search filtering (hide non-matching)
        var visible = true;
        if (currentBagTab && currentBagTab !== 'all' && slotData && !isContainer) {
          var def2 = defs[slotData.itemId] || {};
          var tab = (tuiKhoAPI && tuiKhoAPI.tabOfItem) ? tuiKhoAPI.tabOfItem(def2) : 'material';
          if (tab !== currentBagTab) visible = false;
        }
        if (currentBagSearch && slotData) {
          var kw = currentBagSearch.toLowerCase();
          var nm = '';
          if (isContainer) nm = (tuiKhoAPI.getContainer(player, slotData.containerId) || {}).name || '';
          else { var d = defs[slotData.itemId] || {}; nm = (d.name || slotData.itemId || '').toLowerCase(); }
          if (nm.toLowerCase().indexOf(kw) === -1 && (slotData.itemId || '').toLowerCase().indexOf(kw) === -1) visible = false;
        }
        if (!visible) slotDiv.style.display = 'none';

        slotDiv.addEventListener('click', function () {
          if (isContainer) {
            selectedBagContainerId = slotData.containerId;
            selectedBagSlot = null;
            renderBagGrid();
            return;
          }
          selectedBagSlot = slotIndex;
          selectedBagContainerId = container.id;
          selectedEquipSlot = null;
          renderBagGrid();
          updateItemInfo(slotData, defs);
        });

        gridEl.appendChild(slotDiv);
      })(i);
    }
    renderEquipSlots();
    refreshDetailCard();
  }

  function renderBagContainerBar() {
    var bar = document.getElementById('bag-container-bar');
    if (!bar || !player || !tuiKhoAPI) return;
    bar.innerHTML = '';
    var containers = tuiKhoAPI.getCarriedContainers ? tuiKhoAPI.getCarriedContainers(player) : [];
    // include temp/home/sect as buttons separately
    for (var i = 0; i < containers.length; i++) {
      (function (c) {
        var btn = document.createElement('button');
        btn.className = 'bag-container-btn' + (selectedBagContainerId === c.id ? ' active' : '');
        btn.textContent = c.name;
        btn.addEventListener('click', function () {
          selectedBagContainerId = c.id;
          selectedBagSlot = null;
          renderBagGrid();
        });
        bar.appendChild(btn);
      })(containers[i]);
    }
  }

  function renderBagBreadcrumb() {
    var bc = document.getElementById('bag-breadcrumb');
    if (!bc || !player || !tuiKhoAPI || !selectedBagContainerId) return;
    var path = tuiKhoAPI.getBreadcrumb ? tuiKhoAPI.getBreadcrumb(player, selectedBagContainerId) : [selectedBagContainerId];
    bc.innerHTML = '';
    var label = document.createElement('span');
    label.textContent = (path || []).join(' → ');
    bc.appendChild(label);
    if (path && path.length > 1) {
      var back = document.createElement('button');
      back.className = 'bag-back-btn';
      back.textContent = '← Túi chính';
      back.addEventListener('click', function () {
        if (player && player.tuiKho) {
          selectedBagContainerId = player.tuiKho.defaultContainerId;
          selectedBagSlot = null;
          renderBagGrid();
        }
      });
      bc.appendChild(back);
    }
  }

  function renderBagTabs() {
    var tabsEl = document.getElementById('bag-tabs');
    if (!tabsEl || !tuiKhoAPI) return;
    if (tabsEl.dataset.wired !== '1') {
      tabsEl.dataset.wired = '1';
    }
    tabsEl.innerHTML = '';
    var tabs = tuiKhoAPI.TABS || ['all','gear','fabao','consumable','biphaps','material','quest'];
    var labels = tuiKhoAPI.TAB_LABELS || {};
    for (var i = 0; i < tabs.length; i++) {
      (function (tab) {
        var btn = document.createElement('button');
        btn.className = 'bag-tab' + (currentBagTab === tab ? ' active' : '');
        btn.textContent = labels[tab] || tab;
        btn.addEventListener('click', function () {
          currentBagTab = tab;
          renderBagGrid();
        });
        tabsEl.appendChild(btn);
      })(tabs[i]);
    }
    // search input
    var searchEl = document.getElementById('bag-search');
    if (searchEl && searchEl.dataset.wired !== '1') {
      searchEl.dataset.wired = '1';
      searchEl.addEventListener('input', function () {
        currentBagSearch = searchEl.value || '';
        renderBagGrid();
      });
    }
  }

  function renderBagStorageActions() {
    var el = document.getElementById('bag-storage-actions');
    if (!el || !player || !tuiKhoAPI) return;
    el.innerHTML = '';
    var mapId = (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.getCurrentMapId) ? window.GameEngine.getCurrentMapId() : null;
    var actions = [];
    // Rương Tạm: ở trấn/tông môn
    if (mapId === 'mieu_hoang' || mapId === 'tong-mon') actions.push({ label: 'Rương Tạm', id: player.tuiKho.tempChestId });
    if (mapId === 'mieu_hoang' || mapId === 'tong-mon') actions.push({ label: 'Kho Động Phủ', id: player.tuiKho.homeStorageId });
    if (mapId === 'tong-mon') actions.push({ label: 'Kho Tông Môn', id: player.tuiKho.sectStorageId });
    for (var i = 0; i < actions.length; i++) {
      (function (a) {
        var btn = document.createElement('button');
        btn.className = 'bag-storage-btn';
        btn.textContent = a.label;
        btn.addEventListener('click', function () {
          selectedBagContainerId = a.id;
          selectedBagSlot = null;
          renderBagGrid();
        });
        el.appendChild(btn);
      })(actions[i]);
    }
  }

  // ---------- ĐỢT 6: THẺ CHI TIẾT VẬT PHẨM + TRANG BỊ (mục 2 + mục 18) ----------
  var selectedEquipSlot = null;
  var dropArmTimer = null;

  var ITEM_TYPE_LABELS = { currency: 'Tiền tệ', material: 'Nguyên liệu', gear: 'Trang bị', consumable: 'Đan dược / Tiêu hao' };
  var ITEM_QUALITY_LABELS = { common: 'Phổ thông', good: 'Tốt', rare: 'Hiếm', epic: 'Sử thi', legend: 'Truyền thuyết' };
  var ITEM_QUALITY_COLORS = { common: '#cfd8dc', good: '#7ed491', rare: '#b78bfa', epic: '#ffb74d', legend: '#ff8a65' };
  var ELEM_NAMES = { kim: 'Kim', moc: 'Mộc', thuy: 'Thủy', hoa: 'Hỏa', tho: 'Thổ' };

  function itemDefs() {
    return (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS : {};
  }

  function setIconSprite(el, def, cellPx) {
    if (!el || !def) return;
    // P2B: Bùa Hộ Mệnh chưa có sprite -> giấu icon (không emoji giữ chỗ).
    if (def.hideIcon) {
      el.style.backgroundImage = 'none';
      el.style.width = cellPx + 'px';
      el.style.height = cellPx + 'px';
      return;
    }
    var scale = cellPx / 32; // sheet gốc: 6x7 ô 32px (nền 192x224)
    el.style.backgroundImage = "url('assets/art/icons-sheet.png')";
    el.style.backgroundSize = (192 * scale) + 'px ' + (256 * scale) + 'px';
    el.style.backgroundPosition = (-(def.iconCol || 0) * cellPx) + 'px ' + (-(def.iconRow || 0) * cellPx) + 'px';
    el.style.backgroundRepeat = 'no-repeat';
    el.style.width = cellPx + 'px';
    el.style.height = cellPx + 'px';
  }

  function renderEquipSlots() {
    if (!player) return;
    if (!player.equipment) player.equipment = { weapon: null, armor: null, head: null, shoes: null, belt: null, jewelry: null, phapKhi: null };
    var defs = itemDefs();
    var slots = ['head', 'weapon', 'armor', 'shoes', 'belt', 'jewelry', 'phapKhi'];
    for (var i = 0; i < slots.length; i++) {
      (function (slotName) {
        var wrap = document.getElementById('equip-slot-' + slotName);
        if (!wrap) return;
        var iconEl = wrap.querySelector('.equip-slot-icon');
        var badgeEl = wrap.querySelector('.equip-slot-badge');
        var boxEl = wrap.querySelector('.equip-slot-box');
        var itemId = equipmentIdOf(player.equipment[slotName]);
        var def = itemId ? defs[itemId] : null;
        if (iconEl) {
          if (def) setIconSprite(iconEl, def, 38);
          else { iconEl.style.backgroundImage = 'none'; }
        }
        // BAGLAYOUT: viền ô theo đúng thang phẩm của game (ô trống viền mờ).
        if (boxEl) {
          boxEl.className = 'equip-slot-box' + (def ? ' equipped quality-' + (def.quality || 'common') : '');
        }
        if (badgeEl) badgeEl.classList.toggle('hidden', !def);
        wrap.classList.toggle('selected', selectedEquipSlot === slotName);
        if (!wrap.dataset.wired) {
          wrap.dataset.wired = '1';
          wrap.addEventListener('click', function () {
            if (!player.equipment[slotName]) return;
            selectedEquipSlot = slotName;
            selectedBagSlot = null;
            renderBagGrid();
          });
        }
      })(slots[i]);
    }
    updateBagStats();
    var nameEl = document.getElementById('bag-equip-name');
    if (nameEl) nameEl.textContent = player.name || 'Hà Nhân';
  }

  // BAGLAYOUT: hàng chỉ số trong túi — đọc đúng nguồn số đã có của Bảng Nhân
  // Vật (stateAPI.deriveStats gồm cả trang bị đang mặc), không đổi công thức.
  function updateBagStats() {
    if (!player || !stateAPI || !stateAPI.deriveStats) return;
    // Đợt P2AFIX: truyền player (kèm phẩm Kim Đan) để linhLucMax hiện khớp
    // player.linhLucMax thật (gồm bonus kinh mạch) — như savePlayer.
    var kdPhamBag = (stateAPI && typeof stateAPI.getKimDanPham === 'function') ? stateAPI.getKimDanPham(player) : 0;
    var stats = stateAPI.deriveStats(player.paths, player.equipment, kdPhamBag, player);
    var values = {
      'bag-stat-atk': stats.attack,
      'bag-stat-hp': stats.hpMax,
      'bag-stat-mp': stats.linhLucMax,
      'bag-stat-def': stats.defense,
      'bag-stat-crit': stats.critRate + '%',
      'bag-stat-regen': stats.regenRate + '/s'
    };
    Object.keys(values).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.textContent = values[id];
    });
  }

  // BAGLAYOUT: số ô đã dùng / tổng ô của vật chứa đang mở.
  function updateBagSlotUsage(container) {
    var el = document.getElementById('bag-slot-usage');
    if (!el) return;
    var slots = (container && container.slots) || [];
    var used = 0;
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (s && (s.itemId || s.containerId)) used++;
    }
    el.textContent = used + ' / ' + slots.length;
  }

  // Đợt N1FIX (§8.6): dữ liệu N1 của đồ rèn trong túi. Màu phẩm dùng chung
  // thang HERBQ để khi gộp không lệch (Hạ xám, Trung xanh lá, Thượng xanh
  // dương, Cực tím). Đồ đang mặc không có dữ liệu N1 (chỉ lưu id — §8.1,
  // đợt N1STATS), nên khối này chỉ hiện cho ô trong túi.
  var N1_QUALITY_COLORS = { ha: '#8b8b8b', trung: '#4f9d69', thuong: '#4f83c4', cuc: '#b07ad6' };
  var N1_QUALITY_SHORT = { ha: 'Hạ', trung: 'Trung', thuong: 'Thượng', cuc: 'Cực' };

  function n1Esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function describeN1SlotSafe(slot) {
    if (typeof window !== 'undefined' && window.GameN1 && window.GameN1.describeN1Slot) {
      try { return window.GameN1.describeN1Slot(slot); } catch (e) { return null; }
    }
    return null;
  }

  function detailN1Html(slot) {
    var d = describeN1SlotSafe(slot);
    if (!d) return '';
    var color = N1_QUALITY_COLORS[d.quality] || N1_QUALITY_COLORS.ha;
    var h = '<div class="detail-n1">';
    h += '<div class="detail-stat-line">Phẩm rèn: <b style="color:' + color + '">' + n1Esc(d.qualityName) + '</b></div>';
    if (d.refineLevel > 0) h += '<div class="detail-stat-line">Tinh luyện: <b>+' + d.refineLevel + '</b></div>';
    for (var i = 0; i < d.affixLines.length; i++) {
      h += '<div class="detail-stat-line detail-n1-affix">' + n1Esc(d.affixLines[i]) + '</div>';
    }
    if (d.crafter) h += '<div class="detail-stat-line">[Chế tác: ' + n1Esc(d.crafter) + ']</div>';
    h += '</div>';
    return h;
  }

  function n1ChipText(slot) {
    var d = describeN1SlotSafe(slot);
    if (!d) return null;
    if (d.refineLevel > 0) return '+' + d.refineLevel;
    if (d.quality && d.quality !== 'ha') return N1_QUALITY_SHORT[d.quality] || d.quality;
    return null;
  }

  function detailStatsHtml(def, itemId) {
    if (!def) return '';
    var lines = [];
    if (def.type === 'gear') {
      if (def.atk) lines.push('<div class="detail-stat-line">Công kích <b>+' + def.atk + '</b></div>');
      if (def.def) lines.push('<div class="detail-stat-line">Phòng thủ <b>+' + def.def + '</b></div>');
      if (!lines.length) lines.push('<div class="detail-stat-line">Trang bị vào người để nhận chỉ số.</div>');
    } else if (itemId && itemId.indexOf('dan-') === 0) {
      var elem = itemId.slice(4);
      lines.push('<div class="detail-stat-line">Dùng: <b>+20 tu vi đường ' + (ELEM_NAMES[elem] || elem) + '</b></div>');
    } else if (itemId === 'truc-co-dan') {
      lines.push('<div class="detail-stat-line">Dùng: <b>Đột phá Trúc Cơ</b> khi cả 5 đường đạt 900 tu vi</div>');
    } else if (itemId && itemId.indexOf('nguyen-tinh-') === 0) {
      lines.push('<div class="detail-stat-line">Nguyên liệu then chốt cho luyện đan và đột phá</div>');
    } else if (def.type === 'material') {
      lines.push('<div class="detail-stat-line">Nguyên liệu tu luyện / luyện chế</div>');
    } else if (def.type === 'consumable') {
      lines.push('<div class="detail-stat-line">Có thể dùng trực tiếp từ túi đồ</div>');
    }
    return lines.join('');
  }

  function refreshDetailCard() {
    var emptyEl = document.getElementById('detail-card-empty');
    var contentEl = document.getElementById('detail-card-content');
    if (!emptyEl || !contentEl || !player) return;

    var itemId = null;
    var count = null;
    var equipped = false;
    var selectedSlot = null;
    var equippedData = null;
    if (selectedEquipSlot && player.equipment && player.equipment[selectedEquipSlot]) {
      var eqVal = player.equipment[selectedEquipSlot];
      itemId = equipmentIdOf(eqVal);
      equippedData = (eqVal && typeof eqVal === 'object') ? eqVal : null;
      equipped = true;
    } else if (selectedBagSlot !== null && selectedBagSlot !== undefined) {
      var _slots = currentBagSlots();
      if (_slots && _slots[selectedBagSlot]) {
        selectedSlot = _slots[selectedBagSlot];
        itemId = selectedSlot.itemId;
        count = selectedSlot.count || 1;
      }
    }

    var btnUse = document.getElementById('btn-card-use');
    var btnEquip = document.getElementById('btn-card-equip');
    var btnUnequip = document.getElementById('btn-card-unequip');
    var btnDrop = document.getElementById('btn-card-drop');
    var disarmDrop = function () {
      if (btnDrop) { btnDrop.textContent = 'Bỏ'; btnDrop.classList.remove('armed'); }
      if (dropArmTimer) { clearTimeout(dropArmTimer); dropArmTimer = null; }
    };

    if (!itemId) {
      emptyEl.classList.remove('hidden');
      contentEl.classList.add('hidden');
      disarmDrop();
      return;
    }
    var def = itemDefs()[itemId] || { name: itemId, type: 'material', desc: '' };
    emptyEl.classList.add('hidden');
    contentEl.classList.remove('hidden');

    setIconSprite(document.getElementById('detail-card-icon'), def, 64);
    var nameEl = document.getElementById('detail-card-name');
    if (nameEl) nameEl.textContent = def.name || itemId;
    var badgeEl = document.getElementById('detail-card-badge');
    if (badgeEl) badgeEl.classList.toggle('hidden', !equipped);
    var typeEl = document.getElementById('detail-card-type');
    if (typeEl) typeEl.textContent = ITEM_TYPE_LABELS[def.type] || def.type || 'Vật phẩm';
    var qualEl = document.getElementById('detail-card-quality');
    if (qualEl) {
      qualEl.textContent = ITEM_QUALITY_LABELS[def.quality] || 'Phổ thông';
      qualEl.style.color = ITEM_QUALITY_COLORS[def.quality] || ITEM_QUALITY_COLORS.common;
    }
    var countEl = document.getElementById('detail-card-count');
    if (countEl) countEl.textContent = equipped ? 'Đang trang bị' : ('Số lượng: ' + (count || 1));
    var statsEl = document.getElementById('detail-card-stats');
    if (statsEl) statsEl.innerHTML = detailStatsHtml(def, itemId);
    if (statsEl && equipped && equippedData) statsEl.innerHTML += equipN1Html(equippedData);
    if (statsEl && def.type === 'gear' && tuiKhoAPI && tuiKhoAPI.compareGear) {
      var cmp = tuiKhoAPI.compareGear(player, itemId);
      if (cmp && cmp.ok && cmp.diff) {
        var cmpHtml = '<div class="detail-compare">';
        var keys = ['atk','def'];
        for (var ci = 0; ci < keys.length; ci++) {
          var k = keys[ci];
          var d = cmp.diff[k] || 0;
          var arrow = d > 0 ? '▲' : (d < 0 ? '▼' : '—');
          cmpHtml += '<div>' + k.toUpperCase() + ' ' + arrow + ' ' + (d > 0 ? '+' : '') + d + '</div>';
        }
        cmpHtml += '</div>';
        statsEl.innerHTML += cmpHtml;
      }
    }
    // Đợt N1FIX (§8.6): khối dữ liệu N1 của đồ rèn (chỉ ô trong túi).
    if (statsEl && !equipped && selectedSlot && def.type === 'gear') {
      statsEl.innerHTML += detailN1Html(selectedSlot);
    }
    var descEl = document.getElementById('detail-card-desc');
    if (descEl) descEl.textContent = def.desc || '';

    if (btnUse) btnUse.classList.toggle('hidden', !(def.type === 'consumable' && !equipped));
    if (btnEquip) btnEquip.classList.toggle('hidden', !(def.type === 'gear' && !equipped));
    if (btnUnequip) btnUnequip.classList.toggle('hidden', !equipped);
    // Đợt 6 (mục 15, hồ sơ 25): vật phẩm đã khóa thì không bỏ được
    var _curSlot = (selectedBagSlot !== null && selectedBagSlot !== undefined) ? (currentBagSlots() || [])[selectedBagSlot] : null;
    var isLocked = !equipped && !!(_curSlot && _curSlot.locked) || (!equipped && selectedBagSlot !== null && selectedBagSlot !== undefined && !!(player.bagLocks && player.bagLocks[selectedBagSlot]));
    if (btnDrop) {
      btnDrop.classList.toggle('hidden', !!equipped || def.type === 'currency');
      btnDrop.disabled = isLocked;
      btnDrop.title = isLocked ? 'Vật phẩm đang khóa — mở khóa trước khi bỏ' : '';
    }
    var btnLock = document.getElementById('btn-card-lock');
    if (btnLock) {
      btnLock.classList.toggle('hidden', !!equipped || selectedBagSlot === null || selectedBagSlot === undefined);
      btnLock.textContent = isLocked ? 'Mở khóa' : 'Khóa';
    }
    var btnStar = document.getElementById('btn-card-star');
    if (btnStar) {
      btnStar.classList.toggle('hidden', !!equipped || selectedBagSlot === null || selectedBagSlot === undefined);
      btnStar.textContent = (_curSlot && _curSlot.starred) ? 'Bỏ ghim' : 'Ghim sao';
    }
    var btnQuick = document.getElementById('btn-card-quick');
    if (btnQuick) {
      btnQuick.classList.toggle('hidden', !!equipped || selectedBagSlot === null || selectedBagSlot === undefined);
    }
    // FIXSMALL-2: nút "Lấy ra" chỉ hiện khi đang xem đồ trong Rương Tạm.
    var btnTakeout = document.getElementById('btn-card-takeout');
    if (btnTakeout) {
      var inTempChest = !equipped && selectedBagSlot !== null && selectedBagSlot !== undefined &&
        player.tuiKho && selectedBagContainerId === player.tuiKho.tempChestId;
      btnTakeout.classList.toggle('hidden', !inTempChest);
    }
    disarmDrop();
  }

  function afterBagAction() {
    if (stateAPI && player) stateAPI.savePlayer(player);
    renderBagGrid();
    renderQuickSlots();
    refreshHUD();
  }

  function wireBagDetailControls() {
    var btnUse = document.getElementById('btn-card-use');
    if (btnUse && !btnUse.dataset.wired) {
      btnUse.dataset.wired = '1';
      btnUse.addEventListener('click', function () {
        if (selectedBagSlot === null) return;
        var _useSlots = currentBagSlots();
        if (!_useSlots || !_useSlots[selectedBagSlot]) return;
        var itemId = _useSlots[selectedBagSlot].itemId;
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.useItem) {
          var res = window.GameEngine.useItem(itemId);
          if (res && !res.ok && res.msg) showToast(res.msg);
        }
        afterBagAction();
      });
    }
    var btnEquip = document.getElementById('btn-card-equip');
    if (btnEquip && !btnEquip.dataset.wired) {
      btnEquip.dataset.wired = '1';
      btnEquip.addEventListener('click', function () {
        if (selectedBagSlot === null) return;
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.equipItem) {
          var res = window.GameEngine.equipItem(selectedBagContainerId, selectedBagSlot);
          if (res && !res.ok && res.msg) showToast(res.msg);
          if (res && res.ok && res.slot) selectedEquipSlot = res.slot;
        }
        afterBagAction();
      });
    }
    var btnUnequip = document.getElementById('btn-card-unequip');
    if (btnUnequip && !btnUnequip.dataset.wired) {
      btnUnequip.dataset.wired = '1';
      btnUnequip.addEventListener('click', function () {
        if (!selectedEquipSlot) return;
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.unequipItem) {
          var res = window.GameEngine.unequipItem(selectedEquipSlot);
          if (res && !res.ok && res.msg) showToast(res.msg);
        }
        selectedEquipSlot = null;
        afterBagAction();
      });
    }
    var btnStar = document.getElementById('btn-card-star');
    if (btnStar && !btnStar.dataset.wired) {
      btnStar.dataset.wired = '1';
      btnStar.addEventListener('click', function () {
        if (selectedBagSlot === null) return;
        var _stSlots = currentBagSlots();
        if (!_stSlots || !_stSlots[selectedBagSlot]) return;
        var cId = selectedBagContainerId;
        var nowStarred = !!_stSlots[selectedBagSlot].starred;
        if (tuiKhoAPI && tuiKhoAPI.setStarred) tuiKhoAPI.setStarred(player, cId, selectedBagSlot, !nowStarred);
        showToast(!nowStarred ? 'Đã ghim sao' : 'Đã bỏ ghim');
        afterBagAction();
      });
    }
    var btnQuick = document.getElementById('btn-card-quick');
    if (btnQuick && !btnQuick.dataset.wired) {
      btnQuick.dataset.wired = '1';
      btnQuick.addEventListener('click', function () {
        if (selectedBagSlot === null) return;
        if (!tuiKhoAPI) return;
        var qs = tuiKhoAPI.getQuickSlots(player);
        var idx = -1;
        for (var qi = 0; qi < qs.length; qi++) { if (!qs[qi]) { idx = qi; break; } }
        if (idx === -1) { showToast('4 ô dùng nhanh đã đầy'); return; }
        var r = tuiKhoAPI.setQuickSlot(player, idx, selectedBagContainerId, selectedBagSlot);
        if (r && r.ok) showToast('Đã gắn vào ô dùng nhanh ' + (idx + 1));
        else showToast('Không gắn được ô dùng nhanh');
        renderQuickSlots();
        afterBagAction();
      });
    }
    // FIXSMALL-2: "Lấy ra" — chuyển đồ từ Rương Tạm về túi chính.
    var btnTakeout = document.getElementById('btn-card-takeout');
    if (btnTakeout && !btnTakeout.dataset.wired) {
      btnTakeout.dataset.wired = '1';
      btnTakeout.addEventListener('click', function () {
        if (selectedBagSlot === null) return;
        if (!tuiKhoAPI || !tuiKhoAPI.takeFromTempChest) return;
        var r = tuiKhoAPI.takeFromTempChest(player, selectedBagSlot);
        if (r && r.ok) {
          var def = itemDefs()[r.itemId];
          showToast('Đã lấy ra ' + (r.count || 1) + ' ' + (def ? def.name : r.itemId));
        } else {
          showToast((r && r.msg) || 'Không lấy ra được');
        }
        selectedBagSlot = null;
        afterBagAction();
      });
    }
    var btnLock = document.getElementById('btn-card-lock');
    if (btnLock && !btnLock.dataset.wired) {
      btnLock.dataset.wired = '1';
      btnLock.addEventListener('click', function () {
        if (selectedBagSlot === null) return;
        var _lkSlots = currentBagSlots();
        if (!_lkSlots || !_lkSlots[selectedBagSlot]) return;
        var cId = selectedBagContainerId;
        var nowLocked = !!_lkSlots[selectedBagSlot].locked;
        if (tuiKhoAPI && tuiKhoAPI.setLocked) tuiKhoAPI.setLocked(player, cId, selectedBagSlot, !nowLocked);
        player.bagLocks = player.bagLocks || {};
        if (nowLocked) delete player.bagLocks[selectedBagSlot]; else player.bagLocks[selectedBagSlot] = true;
        showToast(!nowLocked ? 'Đã khóa vật phẩm — không thể bỏ nhầm' : 'Đã mở khóa vật phẩm');
        afterBagAction();
      });
    }
    var btnDrop = document.getElementById('btn-card-drop');
    if (btnDrop && !btnDrop.dataset.wired) {
      btnDrop.dataset.wired = '1';
      btnDrop.addEventListener('click', function () {
        if (selectedBagSlot === null) return;
        var _lockSlots = currentBagSlots();
        if (!_lockSlots || !_lockSlots[selectedBagSlot]) return;
        if ((_lockSlots[selectedBagSlot].locked) || (player.bagLocks && player.bagLocks[selectedBagSlot])) {
          showToast('Vật phẩm đang khóa — mở khóa trước khi bỏ');
          return;
        }
        if (!btnDrop.classList.contains('armed')) {
          btnDrop.classList.add('armed');
          btnDrop.textContent = 'Chắc chắn bỏ?';
          if (dropArmTimer) clearTimeout(dropArmTimer);
          dropArmTimer = setTimeout(function () {
            btnDrop.classList.remove('armed');
            btnDrop.textContent = 'Bỏ';
          }, 3000);
          return;
        }
        var _dropSlots = currentBagSlots();
        if (!_dropSlots || !_dropSlots[selectedBagSlot]) return;
        var slotData = _dropSlots[selectedBagSlot];
        var def = itemDefs()[slotData.itemId];
        if (stateAPI && stateAPI.removeItemFromBag) {
          stateAPI.removeItemFromBag(player, slotData.itemId, 1);
        }
        showToast('Đã bỏ 1 ' + (def ? def.name : slotData.itemId));
        if (!_dropSlots || !_dropSlots[selectedBagSlot]) selectedBagSlot = null;
        afterBagAction();
      });
    }
  }

  // ---------- ĐỢT 6: MODAL ĐỔI TU LUYỆN ĐAN Ở CHẤP SỰ (mục 1) ----------
  function openPillExchangeModal() {
    var modal = document.getElementById('pill-exchange-modal');
    if (!modal) return;
    var ltEl = document.getElementById('pill-exchange-linhthach');
    if (ltEl && player) ltEl.textContent = 'Linh Thạch hiện có: ' + (player.linhThach || 0);
    modal.classList.remove('hidden');
  }

  function closePillExchangeModal() {
    var modal = document.getElementById('pill-exchange-modal');
    if (modal) modal.classList.add('hidden');
  }

  function wirePillExchange() {
    var closeX = document.getElementById('close-pill-exchange-modal');
    if (closeX && !closeX.dataset.wired) { closeX.dataset.wired = '1'; closeX.addEventListener('click', closePillExchangeModal); }
    var closeBtn = document.getElementById('btn-close-pill-modal');
    if (closeBtn && !closeBtn.dataset.wired) { closeBtn.dataset.wired = '1'; closeBtn.addEventListener('click', closePillExchangeModal); }
    var ids = ['btn-pill-kim', 'btn-pill-moc', 'btn-pill-thuy', 'btn-pill-hoa', 'btn-pill-tho'];
    for (var i = 0; i < ids.length; i++) {
      (function (id) {
        var btn = document.getElementById(id);
        if (!btn || btn.dataset.wired) return;
        btn.dataset.wired = '1';
        btn.addEventListener('click', function () {
          var elem = btn.getAttribute('data-element');
          if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.exchangePill) {
            var res = window.GameEngine.exchangePill(elem);
            if (res && res.msg) showToast(res.msg);
          }
          var ltEl = document.getElementById('pill-exchange-linhthach');
          if (ltEl && player) ltEl.textContent = 'Linh Thạch hiện có: ' + (player.linhThach || 0);
          refreshHUD();
        });
      })(ids[i]);
    }
  }

  // ---------- ĐỢT LINHME: VƯỜN LINH MỄ TÔNG MÔN (32 Ô ĐẤT) ----------
  function openTongMonFarmModal() {
    var modal = document.getElementById('tong-mon-farm-modal');
    if (!modal) return;
    renderTongMonFarmModal();
    modal.classList.remove('hidden');
    if (audioAPI && audioAPI.playClick) audioAPI.playClick();
  }

  function closeTongMonFarmModal() {
    var modal = document.getElementById('tong-mon-farm-modal');
    if (modal) modal.classList.add('hidden');
  }

  function renderTongMonFarmModal() {
    var gridEl = document.getElementById('tong-mon-farm-grid');
    if (!gridEl) return;
    var farmApi = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
    if (!farmApi || !player) return;

    farmApi.ensureState(player);
    // Hội tụ PEST: tick lây lan khi modal ruộng mở (cùng nhịp Linh Điền).
    if (farmApi.checkFarmPestSpread) farmApi.checkFarmPestSpread(player, Date.now());
    var pConfigs = farmApi.getPlotsConfig();
    var now = Date.now();
    var html = '';

    // Hàng Pháp Quyết Canh Tác (4 Kỹ Năng)
    html += '<div class="farm-spells-panel" style="margin-bottom:12px; padding:10px; background:rgba(20,28,24,0.8); border:1px solid #7c6838; border-radius:8px;">';
    html += '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">';
    html += '  <span style="font-size:12px; font-weight:bold; color:#ffd700;">PHÁP QUYẾT CANH TÁC (4 KỸ NĂNG)</span>';
    html += '  <span style="font-size:11px; color:#a0c0a0;">Dùng linh lực nhuận trạch toàn bộ ruộng</span>';
    html += '</div>';
    html += '<div class="farm-spells-row" style="display:flex; gap:8px; flex-wrap:wrap;">';
    var spells = farmApi.listFarmSpells ? farmApi.listFarmSpells() : [];
    for (var s = 0; s < spells.length; s++) {
      var sp = spells[s];
      var learned = farmApi.isSpellLearned(player, sp.id);
      var spState = (player.linhDien && player.linhDien.spells) ? player.linhDien.spells[sp.id] : null;
      var cdRemain = (spState && spState.cooldownUntil && spState.cooldownUntil > now)
        ? Math.ceil((spState.cooldownUntil - now) / 1000)
        : 0;
      var castCost = farmApi.getSpellCastCost ? farmApi.getSpellCastCost(player, sp.id) : sp.costMP;
      var btnDisable = !learned || cdRemain > 0 || (player.linhLuc || 0) < castCost;
      var btnText = sp.name + ' (' + castCost + ' LL)';
      if (!learned) btnText += ' [Chưa học]';
      else if (cdRemain > 0) btnText += ' [' + cdRemain + 's]';

      var btnBg = learned ? (btnDisable ? 'background:#202820; opacity:0.6;' : 'background:#243d2c; border-color:#659c6b;') : 'background:#1a1a1a; opacity:0.45;';

      html += '<button class="btn wood farm-spell-btn" data-spell="' + sp.id + '"' + (btnDisable ? ' disabled' : '') + ' style="font-size:11px; padding:6px 10px; ' + btnBg + '" title="' + sp.desc + '">';
      html += sp.icon + ' ' + btnText;
      html += '</button>';
    }
    html += '</div></div>';

    var beds = [
      { id: 'zone_thuong_dien', name: 'Thượng Điền (8 ô đất — Tây Bắc)' },
      { id: 'zone_trung_dien', name: 'Trung Điền (6 ô đất — Trung Tâm)' },
      { id: 'zone_dong_dien', name: 'Đông Điền (8 ô đất — Đông Bắc)' },
      { id: 'zone_ha_dien_1', name: 'Hạ Điền 1 (6 ô đất — Tây Nam)' },
      { id: 'zone_ha_dien_2', name: 'Hạ Điền 2 (4 ô đất — Đông Nam)' }
    ];

    for (var b = 0; b < beds.length; b++) {
      var bed = beds[b];
      html += '<div class="farm-bed-section" style="margin-bottom:10px;">';
      html += '<div class="farm-bed-title">' + bed.name + '</div>';
      html += '<div class="farm-plots-row">';

      for (var i = 0; i < pConfigs.length; i++) {
        var cfg = pConfigs[i];
        if (cfg.zoneId !== bed.id) continue;
        var view = farmApi.getPlotView(player, cfg.id, now);
        var isReady = view.state === 'ready';
        var cardClass = 'farm-plot-card' + (isReady ? ' ready' : '');
        var statusClass = 'farm-plot-status' + (isReady ? ' ready' : '');
        var statusText = '';
        var progressHtml = '';
        var btnHtml = '';

        if (view.state === 'empty') {
          statusText = 'Đất trống';
          btnHtml = '<button class="btn wood farm-plot-btn btn-plot-plant" data-plot="' + cfg.id + '">Gieo Linh Mễ</button>';
        } else if (view.state === 'growing') {
          var pct = Math.min(100, Math.max(0, Math.round(view.progress * 100)));
          var waterTag = view.watered ? ' (Đã tưới)' : '';
          var yieldTag = (view.yieldBonus && view.yieldBonus > 0) ? ' [+' + view.yieldBonus + ' hạt]' : '';
          var pestTag = '';
          if (view.weed) pestTag += ' [Cỏ dại]';
          if (view.pest) pestTag += ' [Sâu linh]';
          if (view.disease) pestTag += ' [Uế bệnh]';
          var skillTag = view.needSkill ? ' [CẦN SKILL]' : (view.needSkillHint ? ' [' + view.needSkillHint + ']' : '');
          statusText = view.name + ' (' + view.remainSec + 's' + waterTag + yieldTag + ')' + pestTag + skillTag;
          progressHtml = '<div class="farm-plot-progress-bar"><div class="farm-plot-progress-fill" style="width:' + pct + '%;"></div></div>';
          if (!view.watered) {
            btnHtml = '<button class="btn wood farm-plot-btn btn-plot-water" data-plot="' + cfg.id + '" style="background:#1b3d54; color:#7fd2ff;">Tưới Nước</button>';
          } else {
            btnHtml = '<button class="btn wood farm-plot-btn" disabled style="opacity:0.6; cursor:default;">Đang Lớn...</button>';
          }
        } else if (view.state === 'ready') {
          var rYieldTag = (view.yieldBonus && view.yieldBonus > 0) ? ' [+' + view.yieldBonus + ']' : '';
          var rPestTag = '';
          if (view.weed) rPestTag += ' [Cỏ dại]';
          if (view.pest) rPestTag += ' [Sâu linh]';
          if (view.disease) rPestTag += ' [Uế bệnh]';
          statusText = view.name + ' (Chín)' + rYieldTag + rPestTag;
          progressHtml = '<div class="farm-plot-progress-bar"><div class="farm-plot-progress-fill" style="width:100%; background:#ffd700;"></div></div>';
          btnHtml = '<button class="btn wood farm-plot-btn btn-plot-harvest" data-plot="' + cfg.id + '" style="background:#473417; color:#ffd700; font-weight:bold;">Thu Hoạch</button>';
        }

        html += '<div class="' + cardClass + '">';
        html += '<div class="farm-plot-idx">Ô #' + (cfg.id + 1) + '</div>';
        html += '<div class="' + statusClass + '">' + statusText + '</div>';
        html += progressHtml;
        html += btnHtml;
        html += '</div>';
      }

      html += '</div></div>';
    }

    gridEl.innerHTML = html;

    var spellBtns = gridEl.querySelectorAll('.farm-spell-btn');
    spellBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sid = btn.getAttribute('data-spell');
        var res = farmApi.castFarmSpell(player, sid, Date.now());
        // Móc VFX theo bậc (như nút thi triển của Linh Điền).
        if (typeof window !== 'undefined' && window.GameVFX && window.GameVFX.onSpellCast) {
          try { window.GameVFX.onSpellCast(res); } catch (e) {}
        }
        if (showToast) showToast(res.msg);
        if (res.ok && audioAPI && audioAPI.playChime) audioAPI.playChime();
        renderTongMonFarmModal();
        refreshHUD();
        if (updateFarmSkillBar) updateFarmSkillBar(typeof currentMapId !== 'undefined' ? currentMapId === 'ruong-linh-me' : false);
      });
    });

    var plantBtns = gridEl.querySelectorAll('.btn-plot-plant');
    plantBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pid = parseInt(btn.getAttribute('data-plot'), 10);
        var res = farmApi.plant(player, pid, 'linh-me', Date.now());
        if (showToast) showToast(res.msg);
        renderTongMonFarmModal();
        refreshHUD();
      });
    });

    var waterBtns = gridEl.querySelectorAll('.btn-plot-water');
    waterBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pid = parseInt(btn.getAttribute('data-plot'), 10);
        var res = farmApi.water(player, pid, Date.now());
        if (showToast) showToast(res.msg);
        renderTongMonFarmModal();
      });
    });

    var harvestBtns = gridEl.querySelectorAll('.btn-plot-harvest');
    harvestBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pid = parseInt(btn.getAttribute('data-plot'), 10);
        var res = farmApi.harvest(player, pid, Date.now());
        if (showToast) showToast(res.msg);
        renderTongMonFarmModal();
        refreshHUD();
      });
    });
  }

  function wireTongMonFarm() {
    var btnHud = document.getElementById('btn-linhme');
    if (btnHud && !btnHud.dataset.wired) {
      btnHud.dataset.wired = '1';
      btnHud.addEventListener('click', openTongMonFarmModal);
    }
    var closeX = document.getElementById('close-tong-mon-farm-modal');
    if (closeX && !closeX.dataset.wired) {
      closeX.dataset.wired = '1';
      closeX.addEventListener('click', closeTongMonFarmModal);
    }
    var modal = document.getElementById('tong-mon-farm-modal');
    if (modal && !modal.dataset.wired) {
      modal.dataset.wired = '1';
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeTongMonFarmModal();
      });
    }
    var btnPlantAll = document.getElementById('btn-farm-plant-all');
    if (btnPlantAll && !btnPlantAll.dataset.wired) {
      btnPlantAll.dataset.wired = '1';
      btnPlantAll.addEventListener('click', function () {
        var farmApi = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
        if (!farmApi || !player) return;
        var res = farmApi.plantAll(player, 'linh-me', Date.now());
        if (showToast) showToast(res.msg);
        renderTongMonFarmModal();
        refreshHUD();
      });
    }
    var btnHarvestAll = document.getElementById('btn-farm-harvest-all');
    if (btnHarvestAll && !btnHarvestAll.dataset.wired) {
      btnHarvestAll.dataset.wired = '1';
      btnHarvestAll.addEventListener('click', function () {
        var farmApi = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
        if (!farmApi || !player) return;
        var res = farmApi.harvestAll(player, Date.now());
        if (showToast) showToast(res.msg);
        renderTongMonFarmModal();
        refreshHUD();
      });
    }

    var btnGotoRuong = document.getElementById('btn-goto-ruong');
    if (btnGotoRuong && !btnGotoRuong.dataset.wired) {
      btnGotoRuong.dataset.wired = '1';
      btnGotoRuong.addEventListener('click', function () {
        closeTongMonFarmModal();
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.switchMap) {
          window.GameEngine.switchMap('ruong-linh-me', { x: 120, y: 420 });
          if (showToast) showToast('Đang bước vào Ruộng Linh Mễ...');
        }
      });
    }

    // Modal thỉnh giáo pháp quyết canh tác
    var closeSpellX = document.getElementById('close-farm-spell-modal');
    if (closeSpellX && !closeSpellX.dataset.wired) {
      closeSpellX.dataset.wired = '1';
      closeSpellX.addEventListener('click', closeFarmSpellLearnModal);
    }
    var btnCloseSpell = document.getElementById('btn-close-farm-spell-modal');
    if (btnCloseSpell && !btnCloseSpell.dataset.wired) {
      btnCloseSpell.dataset.wired = '1';
      btnCloseSpell.addEventListener('click', closeFarmSpellLearnModal);
    }
    var spellModal = document.getElementById('farm-spell-learn-modal');
    if (spellModal && !spellModal.dataset.wired) {
      spellModal.dataset.wired = '1';
      spellModal.addEventListener('click', function (e) {
        if (e.target === spellModal) closeFarmSpellLearnModal();
      });
    }
  }

  // ---------- ĐỢT LINHME-MAP: THANH KỸ NĂNG RUỘNG & THỈNH GIÁO PHÁP QUYẾT ----------
  var lastFarmBarRefresh = 0;

  // PLOTFIELD: chế độ thanh kỹ năng ruộng — 'farm' (Ruộng Linh Mễ, gọi
  // castFarmSpell) hoặc 'linhdien' (Ruộng Linh Điền, gọi castSpell). Chế độ
  // giữ nguyên khi gọi không kèm mode (làm mới đếm ngược, sau khi cast).
  var farmSkillBarMode = 'farm';
  var farmSkillBarVisible = false;

  function updateFarmSkillBar(visible, mode) {
    var bar = document.getElementById('farm-skill-bar');
    if (!bar) return;
    if (mode === 'farm' || mode === 'linhdien') farmSkillBarMode = mode;
    farmSkillBarVisible = !!visible;
    if (!visible) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');

    var slotsEl = document.getElementById('farm-skill-bar-slots');
    if (!slotsEl) return;
    var farmApi = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
    if (!farmApi || !player) return;

    var spells = farmApi.listFarmSpells ? farmApi.listFarmSpells() : [];
    var now = Date.now();
    slotsEl.innerHTML = '';
    var barMode = farmSkillBarMode;

    for (var i = 0; i < spells.length; i++) {
      var sp = spells[i];
      var learned = farmApi.isSpellLearned(player, sp.id);
      var spState = (player.linhDien && player.linhDien.spells) ? player.linhDien.spells[sp.id] : null;
      var cdRemain = (spState && spState.cooldownUntil && spState.cooldownUntil > now)
        ? Math.ceil((spState.cooldownUntil - now) / 1000)
        : 0;
      var barCost = farmApi.getSpellCastCost ? farmApi.getSpellCastCost(player, sp.id) : sp.costMP;
      var disabled = !learned || cdRemain > 0 || (player.linhLuc || 0) < barCost;

      var btn = document.createElement('button');
      btn.className = 'farm-skill-btn' + (disabled ? ' disabled' : '');
      btn.type = 'button';
      btn.setAttribute('data-spell', sp.id);
      if (disabled) btn.disabled = true;
      btn.title = sp.name + ': ' + sp.desc;

      var iconEl = document.createElement('div');
      // ĐợT SKILL-ICON: icon hình thật theo id pháp quyết (thay chữ Hán
      // 'Thủy'/'Mộc'/'Thổ' trước đây); class farm-icon-<id> ở css/style.css.
      iconEl.className = 'farm-skill-icon farm-icon-' + sp.id;
      iconEl.textContent = '';
      btn.appendChild(iconEl);

      var costEl = document.createElement('div');
      costEl.className = 'farm-skill-cost';
      costEl.textContent = learned ? (barCost + 'LL') : 'Khóa';
      btn.appendChild(costEl);

      if (cdRemain > 0) {
        var cdEl = document.createElement('div');
        cdEl.className = 'farm-skill-cd-overlay';
        cdEl.textContent = String(cdRemain);
        btn.appendChild(cdEl);
      }

      (function (spellId, spellName) {
        btn.addEventListener('click', function () {
          var res;
          if (barMode === 'linhdien') {
            // PLOTFIELD: thi triển lên 12 ô Linh Điền — chỉ khi còn đứng gần
            // ruộng (kiểm tra lại tại thời điểm bấm, phòng thanh cũ còn hiện).
            var eng = (typeof window !== 'undefined') ? window.GameEngine : null;
            if (eng && eng.isNearLinhDienField && !eng.isNearLinhDienField()) {
              if (showToast) showToast('Phải đứng tại ruộng Linh Điền mới thi triển được.');
              updateFarmSkillBar(false);
              return;
            }
            var ldApi = (typeof window !== 'undefined') ? window.GameLinhDien : null;
            if (!ldApi || !ldApi.castSpell) return;
            var targetPlot = (eng && eng.getLastLinhDienPlot) ? eng.getLastLinhDienPlot() : -1;
            res = ldApi.castSpell(player, spellId, targetPlot >= 0 ? targetPlot : null, Date.now());
          } else {
            res = farmApi.castFarmSpell(player, spellId, Date.now());
          }
          // Móc VFX theo bậc (như nút thi triển của Linh Điền).
          if (typeof window !== 'undefined' && window.GameVFX && window.GameVFX.onSpellCast) {
            try { window.GameVFX.onSpellCast(res); } catch (e) {}
          }
          if (showToast) showToast(res.msg);
          if (res.ok) {
            if (audioAPI && audioAPI.playChime) audioAPI.playChime();
            if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.spawnFloatingText) {
              window.GameEngine.spawnFloatingText((res.name || spellName) + '!', player.x, player.y - 40, '#7ce898');
            }
          }
          updateFarmSkillBar(true);
          refreshHUD();
        });
      })(sp.id, sp.name);

      slotsEl.appendChild(btn);
    }
  }

  // ---------- ĐỢT DANSKILL-MAP: THANH KỸ NĂNG LUYỆN ĐAN NGOÀI MAP ----------
  // Bui lệnh 06:10 2026-11-24: "Nhấn skill ngoài map chứ không phải hiện
  // trong bảng" — 4 kỹ năng luyện đan thi triển bằng thanh #danskill-bar
  // trên HUD, chỉ hiện khi ở map Đan Phòng (phong-luyen-dan). Cùng hình học
  // neo với #farm-skill-bar (cùng tâm nút Đánh, cùng 4 góc 75/110/145/180°,
  // r=80, nút 44px — xem css/style.css); hai thanh không bao giờ hiện cùng
  // lúc nên dùng chung vị trí neo là hợp lý. Luật trạng thái 6 trạng thái
  // dùng lại GameDanPhong.danskillBtnState (js/danphong.js) — không nhân
  // bản logic; chỉ đổi nơi render từ modal sang HUD + cách mở thẻ Kỹ Năng.
  var danskillBarVisible = false;
  var danskillBarTimerId = null;

  // Áp trạng thái lên một nút đã vẽ (cập nhật tại chỗ, không vẽ lại thanh).
  function danskillBarApplyState(btn, st, dp) {
    btn.classList.remove('is-locked', 'is-cooldown', 'is-low-mana', 'is-pending', 'is-no-toxin');
    if (st.status === 'locked') btn.classList.add('is-locked');
    else if (st.status === 'cooldown') btn.classList.add('is-cooldown');
    else if (st.status === 'low-mana') btn.classList.add('is-low-mana');
    else if (st.status === 'no-toxin') btn.classList.add('is-no-toxin');
    if (st.buffLeftMs > 0) btn.classList.add('is-pending');

    var overlay = btn.querySelector('.danskill-bar-cd-overlay');
    if (overlay) {
      overlay.style.transform = 'scaleY(' + (st.cdLeftMs > 0 ? Math.min(1, st.cdLeftMs / st.cdTotalMs).toFixed(3) : '0') + ')';
    }
    var cdText = btn.querySelector('.danskill-bar-cd-text');
    if (cdText) cdText.textContent = st.cdLeftMs > 0 ? (Math.ceil(st.cdLeftMs / 1000) + 's') : '';
    var lvl = btn.querySelector('.danskill-bar-level');
    if (lvl) lvl.textContent = st.learned ? String(st.level) : '?';
    var costEl = btn.querySelector('.danskill-bar-cost');
    if (costEl) {
      costEl.classList.remove('is-low', 'is-note');
      if (st.status === 'locked') { costEl.textContent = 'Chưa học'; costEl.classList.add('is-note'); }
      else if (st.status === 'no-toxin') { costEl.textContent = 'Hết độc'; costEl.classList.add('is-note'); }
      else if (st.buffLeftMs > 0) { costEl.textContent = 'Còn ' + dp.danskillFmtBuffCountdown(st.buffLeftMs); }
      else if (st.status === 'low-mana') { costEl.textContent = st.cost + ' LL'; costEl.classList.add('is-low'); }
      else { costEl.textContent = st.cost + ' LL'; }
    }
  }

  // Bấm nút trên thanh HUD: trạng thái quyết định hành vi; chỉ trạng thái
  // sẵn sàng mới gọi castSkill. Không dùng disabled — mọi nút đều bấm được
  // và giải thích bằng toast (quy ước cũ của hàng modal).
  function danskillBarHandleClick(skillId) {
    if (!player) return;
    var dk = (typeof window !== 'undefined' && window.GameDanKyNang) ? window.GameDanKyNang : null;
    var dp = (typeof window !== 'undefined' && window.GameDanPhong) ? window.GameDanPhong : null;
    if (!dk || !dp || !dp.danskillBtnState) return;
    dk.ensureState(player);
    var def = dk.getSkillDef(skillId);
    if (!def) return;
    var st = dp.danskillBtnState(player, dk, skillId);
    if (st.status === 'locked') {
      var cond = dk.canLearnSkill(player, skillId);
      if (cond.ok) {
        if (showToast) showToast('Đủ điều kiện học — sang thẻ Kỹ Năng bấm Học (' + def.learnFeeLT + ' Linh Thạch).');
      } else {
        if (showToast) showToast('Chưa học ' + def.name + '. Cần: ' + (cond.missing || []).join(' · ') + ' — sang thẻ Kỹ Năng để học.');
      }
      // Mở bảng Đan Phòng đúng thẻ Kỹ Năng + cuộn đúng thẻ skill.
      if (dp.openPanel) dp.openPanel('skills');
      if (typeof document !== 'undefined') {
        var card = document.getElementById('danskill-card-' + skillId);
        if (card && card.scrollIntoView) card.scrollIntoView({ block: 'start' });
      }
      return;
    }
    if (st.status === 'cooldown') {
      if (showToast) showToast(def.name + ' đang hồi chiêu (còn ' + Math.ceil(st.cdLeftMs / 1000) + ' giây).');
      return;
    }
    if (st.status === 'pending') {
      // Đợt DANSKILL-MAP: GIỮ hành vi chặn thi triển lại khi buff đang chờ
      // như thiết kế cũ (câu hỏi ghi đè buff của Bui tạm gác).
      if (showToast) showToast('Đã thi triển ' + def.name + ' — đang chờ mẻ luyện kế tiếp (còn ' + dp.danskillFmtBuffCountdown(st.buffLeftMs) + ').');
      return;
    }
    if (st.status === 'low-mana') {
      if (showToast) showToast('Linh lực không đủ (cần ' + st.cost + ', đang có ' + (player.linhLuc || 0) + ').');
      return;
    }
    if (st.status === 'no-toxin') {
      if (showToast) showToast('Không có đan độc để giải.');
      return;
    }
    var res = dk.castSkill(player, skillId);
    if (res && res.msg && showToast) showToast(res.msg);
    if (res && res.ok) {
      if (audioAPI && audioAPI.playChime) audioAPI.playChime();
      if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.spawnFloatingText) {
        window.GameEngine.spawnFloatingText(def.name + '!', player.x, player.y - 40, '#7ce898');
      }
    }
    updateDanskillBar(true);
    refreshHUD();
  }

  // Vẽ lại toàn bộ thanh (khi hiện thanh / sau khi cast). Đếm ngược chạy
  // bằng updateDanskillBarInPlace + timer 500ms (không vẽ lại thanh).
  function updateDanskillBar(visible) {
    var bar = document.getElementById('danskill-bar');
    if (!bar) return;
    danskillBarVisible = !!visible;
    if (!visible) {
      bar.classList.add('hidden');
      stopDanskillBarTimer();
      return;
    }
    var dk = (typeof window !== 'undefined' && window.GameDanKyNang) ? window.GameDanKyNang : null;
    var dp = (typeof window !== 'undefined' && window.GameDanPhong) ? window.GameDanPhong : null;
    if (!dk || !dp || !dp.danskillBtnState || !player) { danskillBarVisible = false; bar.classList.add('hidden'); return; }
    dk.ensureState(player);
    bar.classList.remove('hidden');

    var slotsEl = document.getElementById('danskill-bar-slots');
    if (!slotsEl) return;
    slotsEl.innerHTML = '';
    dk.listSkills().forEach(function (def) {
      var st = dp.danskillBtnState(player, dk, def.id);
      var tip = def.name + ' — ' + dk.skillEffectText(def.id, st.level) +
        ' Phí ' + st.cost + ' linh lực, hồi chiêu ' + def.baseCooldownSec + ' giây.';
      var btn = document.createElement('button');
      btn.className = 'danskill-bar-btn danskill-elem-' + def.element;
      btn.type = 'button';
      btn.setAttribute('data-skill-id', def.id);
      btn.setAttribute('aria-label', tip);
      btn.title = tip;
      var icon = document.createElement('div');
      icon.className = 'danskill-bar-icon';
      if (def.icon) icon.style.backgroundImage = "url('" + def.icon + "')";
      btn.appendChild(icon);
      var lvl = document.createElement('span');
      lvl.className = 'danskill-bar-level';
      btn.appendChild(lvl);
      var overlay = document.createElement('div');
      overlay.className = 'danskill-bar-cd-overlay';
      btn.appendChild(overlay);
      var cdText = document.createElement('span');
      cdText.className = 'danskill-bar-cd-text';
      btn.appendChild(cdText);
      var badge = document.createElement('span');
      badge.className = 'danskill-bar-pending-badge';
      badge.textContent = 'Chờ';
      btn.appendChild(badge);
      var cost = document.createElement('div');
      cost.className = 'danskill-bar-cost';
      btn.appendChild(cost);
      danskillBarApplyState(btn, st, dp);
      btn.addEventListener('click', function () { danskillBarHandleClick(def.id); });
      slotsEl.appendChild(btn);
    });
    startDanskillBarTimer();
  }

  // Cập nhật tại chỗ mọi nút trên thanh (hồi chiêu + đếm ngược buff + đổi
  // trạng thái) mà không vẽ lại thanh. Chỉ chạy khi thanh đang hiện.
  function updateDanskillBarInPlace() {
    if (!danskillBarVisible) return;
    if (typeof document === 'undefined') return;
    var dk = (typeof window !== 'undefined' && window.GameDanKyNang) ? window.GameDanKyNang : null;
    var dp = (typeof window !== 'undefined' && window.GameDanPhong) ? window.GameDanPhong : null;
    if (!dk || !dp || !dp.danskillBtnState || !player) return;
    var btns = document.querySelectorAll('#danskill-bar .danskill-bar-btn');
    for (var i = 0; i < btns.length; i++) {
      var id = btns[i].getAttribute('data-skill-id');
      if (!id || !dk.getSkillDef(id)) continue;
      danskillBarApplyState(btns[i], dp.danskillBtnState(player, dk, id), dp);
    }
  }

  // Timer đếm ngược thanh HUD: chạy 500ms chỉ khi thanh đang hiện (map Đan
  // Phòng); dừng ngay khi rời map để khỏi tốn công vô ích.
  function startDanskillBarTimer() {
    if (typeof setInterval === 'undefined') return;
    stopDanskillBarTimer();
    danskillBarTimerId = setInterval(updateDanskillBarInPlace, 500);
  }
  function stopDanskillBarTimer() {
    if (danskillBarTimerId) { clearInterval(danskillBarTimerId); danskillBarTimerId = null; }
  }

  function openFarmSpellLearnModal() {
    var modal = document.getElementById('farm-spell-learn-modal');
    if (!modal) return;
    renderFarmSpellLearnModal();
    modal.classList.remove('hidden');
    if (audioAPI && audioAPI.playClick) audioAPI.playClick();
  }

  function closeFarmSpellLearnModal() {
    var modal = document.getElementById('farm-spell-learn-modal');
    if (modal) modal.classList.add('hidden');
  }

  // HỘI TỤ (lệnh Bui 01:32): modal này chỉ XEM trạng thái 4 pháp quyết —
  // học duy nhất qua Trưởng Lão Dược Điền + nhiệm vụ nhập tông, không bán
  // bằng Linh Thạch nữa.
  function renderFarmSpellLearnModal() {
    var listEl = document.getElementById('farm-spell-learn-list');
    if (!listEl) return;
    var farmApi = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
    if (!farmApi || !player) return;

    var spells = farmApi.listFarmSpells ? farmApi.listFarmSpells() : [];
    var html = '';

    for (var i = 0; i < spells.length; i++) {
      var sp = spells[i];
      var learned = farmApi.isSpellLearned(player, sp.id);
      var spState = (player.linhDien && player.linhDien.spells) ? player.linhDien.spells[sp.id] : null;
      var cost = farmApi.getSpellCastCost ? farmApi.getSpellCastCost(player, sp.id) : sp.costMP;
      var levelTxt = (spState && spState.level) ? ('Cấp ' + spState.level) : 'Cấp 1';
      var usesTxt = (spState && spState.uses) ? (' · đã thi ' + spState.uses + ' lần') : '';

      html += '<div class="farm-spell-learn-item">';
      html += '  <div style="flex:1;">';
      html += '    <div style="font-size:14px; font-weight:700; color:#ffd700;">' + sp.icon + ' ' + sp.name + ' <span style="font-size:11px; color:#7fd2ff;">(' + cost + ' LL, hồi ' + sp.cooldownSec + 's)</span></div>';
      html += '    <div style="font-size:12px; color:#cbd5e1; margin-top:3px;">' + sp.desc + '</div>';
      html += '  </div>';
      html += '  <div style="text-align:right;">';
      if (learned) {
        html += '    <span style="color:#58b858; font-weight:bold; font-size:13px;">Đã Lĩnh Ngộ</span>';
        html += '    <div style="font-size:11px; color:#94a3b8; margin-top:3px;">' + levelTxt + usesTxt + '</div>';
      } else {
        html += '    <span style="color:#ffb84d; font-weight:bold; font-size:12px;">Chưa học</span>';
        html += '    <div style="font-size:11px; color:#94a3b8; margin-top:3px;">Học qua Trưởng Lão Dược Điền<br>(nhiệm vụ nhập tông, miễn phí)</div>';
      }
      html += '  </div>';
      html += '</div>';
    }

    listEl.innerHTML = html;
  }

  // ---------- ĐỢT LINHME: ĐỔI LINH THỰC (THỨC ĂN HỒI PHỤC THEO GIỜ) ----------
  function openFoodExchangeModal() {
    var modal = document.getElementById('food-exchange-modal');
    if (!modal) return;
    renderFoodExchangeModal();
    modal.classList.remove('hidden');
    if (audioAPI && audioAPI.playClick) audioAPI.playClick();
  }

  function closeFoodExchangeModal() {
    var modal = document.getElementById('food-exchange-modal');
    if (modal) modal.classList.add('hidden');
  }

  function renderFoodExchangeModal() {
    var listEl = document.getElementById('food-exchange-list');
    if (!listEl) return;
    var foodApi = (typeof window !== 'undefined') ? window.GameFoodBuff : null;
    if (!foodApi || !player) return;

    var recipes = foodApi.getRecipes();
    var html = '';

    for (var i = 0; i < recipes.length; i++) {
      var r = recipes[i];
      var def = foodApi.getFoodDef(r.foodId);
      var canCraft = foodApi.canCraftFood(player, r.foodId);

      var costParts = [];
      for (var c = 0; c < r.cost.length; c++) {
        var req = r.cost[c];
        var curCount = (stateAPI && stateAPI.countItemInBag) ? stateAPI.countItemInBag(player, req.itemId) : 0;
        var isEnough = curCount >= req.count;
        var color = isEnough ? '#98ff98' : '#ff7a7a';
        costParts.push('<span style="color:' + color + ';">' + (req.name || req.itemId) + ' (' + curCount + '/' + req.count + ')</span>');
      }

      var durationHours = def ? (def.durationSec / 3600) : 1;
      var rateText = def ? ('+' + def.hpPerTick + ' Khí Huyết & +' + def.mpPerTick + ' Linh Lực mỗi ' + def.tickIntervalSec + 's (kéo dài ' + durationHours + ' giờ)') : '';

      html += '<div class="food-exchange-item">';
      html += '  <div style="flex:1;">';
      html += '    <div class="food-info-head">' + r.name + '</div>';
      html += '    <div class="food-info-desc" style="color:#8be38b;">' + rateText + '</div>';
      html += '    <div class="food-info-desc">' + r.desc + '</div>';
      html += '    <div class="food-info-cost">Nguyên liệu: ' + costParts.join(', ') + '</div>';
      html += '  </div>';
      html += '  <div>';
      var disabledAttr = canCraft.ok ? '' : ' disabled style="opacity:0.5; cursor:not-allowed;"';
      html += '    <button class="btn wood btn-craft-food" data-food="' + r.foodId + '"' + disabledAttr + '>Nấu / Đổi</button>';
      html += '  </div>';
      html += '</div>';
    }

    listEl.innerHTML = html;

    var craftBtns = listEl.querySelectorAll('.btn-craft-food');
    craftBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var fid = btn.getAttribute('data-food');
        var res = foodApi.craftFood(player, fid);
        if (showToast) showToast(res.msg);
        renderFoodExchangeModal();
        refreshHUD();
      });
    });
  }

  function wireFoodExchange() {
    var closeX = document.getElementById('close-food-exchange-modal');
    if (closeX && !closeX.dataset.wired) {
      closeX.dataset.wired = '1';
      closeX.addEventListener('click', closeFoodExchangeModal);
    }
    var closeBtn = document.getElementById('btn-close-food-modal');
    if (closeBtn && !closeBtn.dataset.wired) {
      closeBtn.dataset.wired = '1';
      closeBtn.addEventListener('click', closeFoodExchangeModal);
    }
    var modal = document.getElementById('food-exchange-modal');
    if (modal && !modal.dataset.wired) {
      modal.dataset.wired = '1';
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeFoodExchangeModal();
      });
    }
    var hudFoodBadge = document.getElementById('hud-food-buff');
    if (hudFoodBadge && !hudFoodBadge.dataset.wired) {
      hudFoodBadge.dataset.wired = '1';
      hudFoodBadge.addEventListener('click', openFoodExchangeModal);
    }
  }

  // ---------- ĐỢT LINHME: VIỆC VỤ TÔNG MÔN (CANH TÁC LINH MỄ) ----------
  function openSectQuestModal() {
    var modal = document.getElementById('sect-quest-modal');
    if (!modal) return;
    renderSectQuestModal();
    modal.classList.remove('hidden');
    if (audioAPI && audioAPI.playClick) audioAPI.playClick();
  }

  function closeSectQuestModal() {
    var modal = document.getElementById('sect-quest-modal');
    if (modal) modal.classList.add('hidden');
  }

  function renderSectQuestModal() {
    var listEl = document.getElementById('sect-quest-list');
    if (!listEl) return;
    var farmApi = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
    if (!farmApi || !player) return;

    farmApi.ensureState(player);
    var quests = farmApi.getSectQuests();
    var html = '';

    for (var i = 0; i < quests.length; i++) {
      var q = quests[i];
      var isActive = (player.sectQuests && player.sectQuests.activeQuestId === q.id);
      var checkCanComplete = farmApi.canCompleteSectQuest(player, q.id);
      var completedTimes = (player.sectQuests && player.sectQuests.completedCount && player.sectQuests.completedCount[q.id]) || 0;

      var reqParts = [];
      for (var r = 0; r < q.requirements.length; r++) {
        var req = q.requirements[r];
        var curCount = (stateAPI && stateAPI.countItemInBag) ? stateAPI.countItemInBag(player, req.itemId) : 0;
        var isEnough = curCount >= req.count;
        var color = isEnough ? '#98ff98' : '#ff7a7a';
        reqParts.push('<span style="color:' + color + ';">' + req.name + ' (' + curCount + '/' + req.count + ')</span>');
      }

      var rewardDesc = '+' + q.rewardLT + ' Linh Thạch';
      if (q.rewardItems && q.rewardItems.length > 0) {
        for (var rw = 0; rw < q.rewardItems.length; rw++) {
          rewardDesc += ', +' + q.rewardItems[rw].count + ' ' + (q.rewardItems[rw].name || q.rewardItems[rw].itemId);
        }
      }
      if (q.congHien > 0) {
        rewardDesc += ', +' + q.congHien + ' Cống Hiến Tông';
      }

      var actionBtn = '';
      if (!isActive) {
        actionBtn = '<button class="btn wood btn-accept-sect-quest" data-quest="' + q.id + '">Nhận Việc</button>';
      } else {
        if (checkCanComplete.ok) {
          actionBtn = '<button class="btn wood btn-complete-sect-quest" data-quest="' + q.id + '" style="background:#23591d; border-color:#58b858; color:#98ff98; font-weight:bold;">Nộp Hoàn Thành</button>';
        } else {
          actionBtn = '<button class="btn wood" disabled style="opacity:0.5; cursor:not-allowed;">Đang Làm (Chưa Đủ)</button>';
        }
      }

      html += '<div class="sect-quest-item">';
      html += '  <div style="flex:1;">';
      html += '    <div class="food-info-head" style="color:#a8d1ff;">' + q.name + (completedTimes > 0 ? (' <span style="font-size:11px; color:#88a;">(Đã hoàn thành: ' + completedTimes + ' lần)</span>') : '') + '</div>';
      html += '    <div class="food-info-desc">' + q.desc + '</div>';
      html += '    <div class="food-info-cost">Yêu cầu nộp: ' + reqParts.join(', ') + '</div>';
      html += '    <div class="food-info-cost" style="color:#ffd700;">Phần thưởng: ' + rewardDesc + '</div>';
      html += '  </div>';
      html += '  <div>' + actionBtn + '</div>';
      html += '</div>';
    }

    listEl.innerHTML = html;

    var acceptBtns = listEl.querySelectorAll('.btn-accept-sect-quest');
    acceptBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var qid = btn.getAttribute('data-quest');
        var res = farmApi.acceptSectQuest(player, qid);
        if (showToast) showToast(res.msg);
        renderSectQuestModal();
        refreshHUD();
      });
    });

    var completeBtns = listEl.querySelectorAll('.btn-complete-sect-quest');
    completeBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var qid = btn.getAttribute('data-quest');
        var res = farmApi.completeSectQuest(player, qid);
        if (showToast) showToast(res.msg);
        renderSectQuestModal();
        refreshHUD();
      });
    });
  }

  function wireSectQuests() {
    var closeX = document.getElementById('close-sect-quest-modal');
    if (closeX && !closeX.dataset.wired) {
      closeX.dataset.wired = '1';
      closeX.addEventListener('click', closeSectQuestModal);
    }
    var closeBtn = document.getElementById('btn-close-sect-quest-modal');
    if (closeBtn && !closeBtn.dataset.wired) {
      closeBtn.dataset.wired = '1';
      closeBtn.addEventListener('click', closeSectQuestModal);
    }
    var modal = document.getElementById('sect-quest-modal');
    if (modal && !modal.dataset.wired) {
      modal.dataset.wired = '1';
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeSectQuestModal();
      });
    }
  }

  function updateItemInfo(slotData, defs) {
    var nameEl = document.getElementById('bag-info-name');
    var descEl = document.getElementById('bag-info-desc');
    if (!slotData || !slotData.itemId) {
      if (nameEl) nameEl.textContent = 'Ô trống';
      if (descEl) descEl.textContent = '';
      return;
    }
    var def = defs[slotData.itemId];
    if (nameEl) nameEl.textContent = def ? def.name : slotData.itemId;
    if (descEl) descEl.textContent = (def ? def.desc : '') + ' (Số lượng: ' + (slotData.count || 1) + ')';
  }

  // ---------- ĐỢT E4: BẢNG TREO THƯỞNG 2 BẢNG + TIỆM CỐNG HIẾN TÔNG MÔN ----------

  function openBountyBoardModal(boardId) {
    var modal = document.getElementById('bounty-modal');
    if (!modal) return;
    var titleEl = document.getElementById('bounty-modal-title');
    var subEl = document.getElementById('bounty-modal-sub');
    var bodyEl = document.getElementById('bounty-modal-body');
    if (!bodyEl) return;

    var isSect = (boardId === 'board_sect');
    if (titleEl) titleEl.textContent = isSect ? 'BẢNG TREO THƯỞNG TÔNG MÔN' : 'BẢNG TREO THƯỞNG TRẤN';
    if (subEl) subEl.textContent = isSect ? 'Nhiệm vụ tông môn — Thưởng Linh Thạch & Điểm Cống Hiến' : 'Nhiệm vụ lặp lại — Thưởng Linh Thạch hỗ trợ tu sĩ';

    var qAPI = (typeof window !== 'undefined' && window.GameQuests) ? window.GameQuests : null;
    if (!qAPI) return;

    var quests = qAPI.getBoardQuests(player, boardId);
    bodyEl.innerHTML = '';

    if (quests.length === 0) {
      bodyEl.innerHTML = '<div style="padding:20px;text-align:center;color:#aaa;">Không có nhiệm vụ nào trên bảng lúc này.</div>';
    } else {
      for (var i = 0; i < quests.length; i++) {
        (function (item) {
          var def = item.def;
          var status = item.status;
          var card = document.createElement('div');
          card.className = 'bounty-card ' + status;

          var info = document.createElement('div');
          info.className = 'bounty-info';

          var title = document.createElement('div');
          title.className = 'bounty-title';
          title.textContent = def.title;

          var desc = document.createElement('div');
          desc.className = 'bounty-desc';
          desc.textContent = def.desc;

          var meta = document.createElement('div');
          meta.className = 'bounty-meta';
          var rewText = [];
          if (def.rewards && def.rewards.linhThach) rewText.push('<span class="reward-lt">+' + def.rewards.linhThach + ' LT</span>');
          if (def.rewards && def.rewards.sectContribution) rewText.push('<span class="reward-sect">+' + def.rewards.sectContribution + ' Cống Hiến</span>');
          meta.innerHTML = rewText.join(' · ');

          // Tiến độ nếu đang làm
          if (item.progress && def.objectives) {
            var progTexts = [];
            for (var j = 0; j < def.objectives.length; j++) {
              var obj = def.objectives[j];
              var oP = item.progress.objectives && item.progress.objectives[obj.id];
              var cur = oP ? oP.current : 0;
              progTexts.push('Tiến độ: ' + cur + '/' + obj.needed);
            }
            if (progTexts.length > 0) {
              var pDiv = document.createElement('div');
              pDiv.style.fontSize = '11px';
              pDiv.style.color = status === 'ready_to_turn_in' ? '#ffd700' : '#88e0ef';
              pDiv.textContent = progTexts.join(', ');
              meta.appendChild(pDiv);
            }
          }

          info.appendChild(title);
          info.appendChild(desc);
          info.appendChild(meta);
          card.appendChild(info);

          // Nút hành động
          var actWrap = document.createElement('div');
          actWrap.style.display = 'flex';
          actWrap.style.gap = '6px';
          actWrap.style.alignItems = 'center';

          if (status === 'available') {
            var btnAccept = document.createElement('button');
            btnAccept.type = 'button';
            btnAccept.className = 'btn wood';
            btnAccept.textContent = 'Nhận Việc';
            btnAccept.addEventListener('click', function () {
              var r = qAPI.acceptQuest(player, def.id);
              if (r && r.msg) showToast(r.msg);
              openBountyBoardModal(boardId);
              refreshHUD();
            });
            actWrap.appendChild(btnAccept);
          } else if (status === 'ready_to_turn_in') {
            var btnTurnIn = document.createElement('button');
            btnTurnIn.type = 'button';
            btnTurnIn.className = 'btn gold';
            btnTurnIn.textContent = 'Trả Việc';
            btnTurnIn.addEventListener('click', function () {
              var r = qAPI.turnInQuest(player, def.id);
              if (r && r.msg) showToast(r.msg);
              openBountyBoardModal(boardId);
              refreshHUD();
            });
            actWrap.appendChild(btnTurnIn);
          } else if (status === 'in_progress') {
            var spanProg = document.createElement('span');
            spanProg.style.fontSize = '12px';
            spanProg.style.color = '#88e0ef';
            spanProg.textContent = 'Đang làm';
            actWrap.appendChild(spanProg);

            var btnAbandon = document.createElement('button');
            btnAbandon.type = 'button';
            btnAbandon.className = 'btn wood';
            btnAbandon.style.fontSize = '11px';
            btnAbandon.textContent = 'Hủy';
            btnAbandon.addEventListener('click', function () {
              qAPI.abandonQuest(player, def.id);
              openBountyBoardModal(boardId);
              refreshHUD();
            });
            actWrap.appendChild(btnAbandon);
          } else if (status === 'on_cooldown') {
            var spanCd = document.createElement('span');
            spanCd.style.fontSize = '12px';
            spanCd.style.color = '#ff9800';
            spanCd.textContent = 'Hồi (' + item.remainCooldownSec + 's)';
            actWrap.appendChild(spanCd);
          } else if (status === 'locked') {
            var spanLock = document.createElement('span');
            spanLock.style.fontSize = '11px';
            spanLock.style.color = '#e57373';
            spanLock.textContent = item.msg || 'Chưa mở';
            actWrap.appendChild(spanLock);
          } else if (status === 'completed') {
            var spanDone = document.createElement('span');
            spanDone.style.fontSize = '12px';
            spanDone.style.color = '#81c784';
            spanDone.textContent = 'Đã xong';
            actWrap.appendChild(spanDone);
          }

          card.appendChild(actWrap);
          bodyEl.appendChild(card);
        })(quests[i]);
      }
    }

    modal.classList.remove('hidden');
  }

  function closeBountyBoardModal() {
    var modal = document.getElementById('bounty-modal');
    if (modal) modal.classList.add('hidden');
  }

  function openSectShopModal() {
    var modal = document.getElementById('sect-shop-modal');
    if (!modal) return;
    var statusEl = document.getElementById('sect-shop-header-status');
    var bodyEl = document.getElementById('sect-shop-body');
    if (!bodyEl) return;

    var qAPI = (typeof window !== 'undefined' && window.GameQuests) ? window.GameQuests : null;
    if (!qAPI) return;

    var qs = player && player.questState ? player.questState : qAPI.ensureQuestState(player);
    var sect = qs.sect || { rank: 1, contribution: 0, lifetimeContribution: 0 };
    var rankInfo = qAPI.getSectRankInfo(sect.rank || 1);

    if (statusEl) {
      statusEl.innerHTML = '<span>Chức vụ: <b>' + rankInfo.name + '</b> (Bậc ' + (sect.rank || 1) + ')</span>' +
        '<span>Điểm Cống Hiến: <b>' + (sect.contribution || 0) + '</b> (Trọn đời: ' + (sect.lifetimeContribution || 0) + ')</span>' +
        '<span>Linh Thạch: <b>' + (player ? (player.linhThach || 0) : 0) + '</b></span>';
    }

    var items = qAPI.getSectShopItems(player);
    bodyEl.innerHTML = '';

    for (var i = 0; i < items.length; i++) {
      (function (it) {
        var card = document.createElement('div');
        card.className = 'sect-shop-card';

        var info = document.createElement('div');
        info.className = 'sect-shop-info';

        var title = document.createElement('div');
        title.className = 'sect-shop-title';
        title.textContent = it.name;

        var desc = document.createElement('div');
        desc.className = 'sect-shop-desc';
        desc.textContent = it.desc;

        var meta = document.createElement('div');
        meta.className = 'sect-shop-meta';
        var priceHtml = 'Giá: <span class="reward-sect">' + it.costContribution + ' Cống Hiến</span> + <span class="reward-lt">' + it.costLinhThach + ' LT</span>';
        if (it.hasDiscount) {
          priceHtml += ' <span style="color:#ffd700;font-size:10px;background:#4a3800;padding:1px 4px;border-radius:3px;">-20% Chân Truyền</span>';
        }
        if (it.npcDiscountPct) {
          priceHtml += ' <span style="color:#9fe870;font-size:10px;background:#1e3a12;padding:1px 4px;border-radius:3px;">-' + it.npcDiscountPct + '% Hảo Cảm</span>';
        }
        meta.innerHTML = priceHtml;

        info.appendChild(title);
        info.appendChild(desc);
        info.appendChild(meta);
        card.appendChild(info);

        var btnBuy = document.createElement('button');
        btnBuy.type = 'button';
        if (it.canBuy) {
          btnBuy.className = 'btn wood';
          btnBuy.textContent = 'Đổi Vật Phẩm';
          btnBuy.addEventListener('click', function () {
            var r = qAPI.buySectShopItem(player, it.itemId);
            if (r && r.msg) showToast(r.msg);
            openSectShopModal();
            refreshHUD();
          });
        } else {
          btnBuy.className = 'btn wood disabled';
          btnBuy.disabled = true;
          btnBuy.textContent = it.lockReason || 'Không thể đổi';
        }

        card.appendChild(btnBuy);
        bodyEl.appendChild(card);
      })(items[i]);
    }

    modal.classList.remove('hidden');
  }

  function closeSectShopModal() {
    var modal = document.getElementById('sect-shop-modal');
    if (modal) modal.classList.add('hidden');
  }

  function wireBountyModals() {
    var closeBountyBtn = document.getElementById('close-bounty-modal');
    if (closeBountyBtn && !closeBountyBtn.dataset.wired) {
      closeBountyBtn.dataset.wired = '1';
      closeBountyBtn.addEventListener('click', closeBountyBoardModal);
    }
    var closeSectShopBtn = document.getElementById('close-sect-shop-modal');
    if (closeSectShopBtn && !closeSectShopBtn.dataset.wired) {
      closeSectShopBtn.dataset.wired = '1';
      closeSectShopBtn.addEventListener('click', closeSectShopModal);
    }
  }

  /**
   * Hiển thị bảng gục ngã (Death Modal)
   */
  function showDeathModal(revivalPool) {
    var modal = document.getElementById('death-modal');
    var titleEl = modal ? modal.querySelector('.death-title') : null;
    if (titleEl && typeof window !== 'undefined' && window.GameEngine && window.GameEngine.getCurrentMap) {
      var cur = window.GameEngine.getCurrentMap();
      if (cur && cur.name) titleEl.textContent = 'BẠN ĐÃ GỤC TẠI ' + cur.name.toUpperCase();
    }
    var poolEl = document.getElementById('death-pool-count');
    var btnSpot = document.getElementById('btn-revive-spot');
    var pool = revivalPool !== undefined ? revivalPool : (player ? player.revivalPool : 5);

    if (poolEl) poolEl.textContent = pool + ' / 5';
    if (btnSpot) {
      if (pool <= 0) {
        btnSpot.disabled = true;
        btnSpot.style.opacity = '0.5';
        btnSpot.title = 'Đã hết lượt hồi sinh tại chỗ';
      } else {
        btnSpot.disabled = false;
        btnSpot.style.opacity = '1.0';
      }
    }
    if (modal) modal.classList.remove('hidden');
  }

  function hideDeathModal() {
    var modal = document.getElementById('death-modal');
    if (modal) modal.classList.add('hidden');
  }

  var deathSubtitleBase = '';
  /**
   * Đợt P2B (48§2): dòng phụ của modal chết đếm giờ trạng thái hồn. sec = 0
   * thì trả lại câu gốc (hết hồn -> modal chết như hiện tại).
   */
  function setDeathSoulStatus(sec) {
    var modal = document.getElementById('death-modal');
    var el = modal ? modal.querySelector('.death-subtitle') : null;
    if (!el) return;
    if (!deathSubtitleBase) deathSubtitleBase = el.textContent;
    if (sec > 0) {
      el.textContent = 'Hồn lìa khỏi xác — còn ' + sec + ' giây quan sát (không thể đánh, không nhặt đồ).';
    } else {
      el.textContent = deathSubtitleBase;
    }
  }

  /**
   * Hiển thị bảng tổng kết farm
   */
  function showSessionSummary(summaryData) {
    var modal = document.getElementById('session-summary-modal');
    if (!modal || !summaryData) return;

    var timeEl = document.getElementById('summary-time');
    var killsEl = document.getElementById('summary-kills');
    var tuviEl = document.getElementById('summary-tuvi');
    var ltEl = document.getElementById('summary-linhthach');
    var lootListEl = document.getElementById('summary-loot-list');

    var durationSec = Math.round((Date.now() - (summaryData.startTime || Date.now())) / 1000);
    var mins = Math.floor(durationSec / 60);
    var secs = durationSec % 60;
    if (timeEl) timeEl.textContent = mins + ' phút ' + secs + ' giây';
    if (killsEl) killsEl.textContent = summaryData.kills || 0;
    if (tuviEl) tuviEl.textContent = '+' + (summaryData.tuViMoc || 0);
    if (ltEl) ltEl.textContent = '+' + (summaryData.linhThach || 0);

    if (lootListEl) {
      lootListEl.innerHTML = '';
      var lootArr = summaryData.notableLoot || [];
      if (lootArr.length === 0) {
        lootListEl.innerHTML = '<span style="font-size:12px;color:#889988;">Không có</span>';
      } else {
        for (var i = 0; i < lootArr.length; i++) {
          var chip = document.createElement('span');
          chip.className = 'loot-chip';
          chip.textContent = lootArr[i];
          lootListEl.appendChild(chip);
        }
      }
    }

    modal.classList.remove('hidden');
  }

  /**
   * Vẽ Vòng Tương Sinh SVG (~84px)
   */
  function renderRingWidget() {
    var container = document.getElementById('tuong-sinh-ring');
    if (!container || !player) return;

    var size = 84;
    var center = size / 2;
    var radius = 27;

    var nodes = [
      { id: 'kim', label: 'Kim', color: '#e8cb69', dark: '#50431a' },
      { id: 'thuy', label: 'Thủy', color: '#56a7e8', dark: '#183854' },
      { id: 'moc', label: 'Mộc', color: '#55d882', dark: '#184d2a' },
      { id: 'hoa', label: 'Hỏa', color: '#e86255', dark: '#521f1a' },
      { id: 'tho', label: 'Thổ', color: '#d89b55', dark: '#4a3217' }
    ];

    var minTuVi = stateAPI ? stateAPI.harmonyOf(player.paths) : 0;
    var weakElement = 'kim';
    var p = player.paths || {};
    var tuViMap = {
      kim: (p.kim && p.kim.tuVi) || 0,
      thuy: (p.thuy && p.thuy.tuVi) || 0,
      moc: (p.moc && p.moc.tuVi) || 0,
      hoa: (p.hoa && p.hoa.tuVi) || 0,
      tho: (p.tho && p.tho.tuVi) || 0
    };
    for (var k in tuViMap) {
      if (tuViMap[k] === minTuVi) {
        weakElement = k;
        break;
      }
    }

    var svg = ['<svg class="ring-svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">'];
    svg.push('<circle cx="' + center + '" cy="' + center + '" r="' + radius + '" fill="none" stroke="rgba(243,217,78,0.25)" stroke-width="1.2" stroke-dasharray="2,3"/>');

    var positions = [];
    for (var i = 0; i < 5; i++) {
      var angle = -Math.PI / 2 + (i * 2 * Math.PI / 5);
      var nx = center + radius * Math.cos(angle);
      var ny = center + radius * Math.sin(angle);
      positions.push({ x: nx, y: ny });
    }

    for (var j = 0; j < 5; j++) {
      var p1 = positions[j];
      var p2 = positions[(j + 1) % 5];
      svg.push('<line x1="' + p1.x + '" y1="' + p1.y + '" x2="' + p2.x + '" y2="' + p2.y + '" stroke="rgba(243,217,78,0.35)" stroke-width="1"/>');
    }

    for (var n = 0; n < nodes.length; n++) {
      var node = nodes[n];
      var pos = positions[n];
      var isWeak = (node.id === weakElement);
      var strokeColor = isWeak ? '#ff4a4a' : node.color;
      var strokeWidth = isWeak ? '2.4' : '1.2';
      var rNode = isWeak ? 8.5 : 7.5;

      svg.push('<circle cx="' + pos.x + '" cy="' + pos.y + '" r="' + rNode + '" fill="' + node.dark + '" stroke="' + strokeColor + '" stroke-width="' + strokeWidth + '"/>');
      svg.push('<text x="' + pos.x + '" y="' + (pos.y + 3) + '" fill="' + node.color + '" font-size="7.5" font-weight="bold" text-anchor="middle" font-family="Noto Serif, serif">' + node.label + '</text>');
    }

    svg.push('</svg>');
    container.innerHTML = svg.join('');
  }

  /**
   * Cập nhật thông số HUD
   */
  // FIXSMALL-3: biến hatFaceProbe đã gỡ cùng khối thăm dò hanhan-face-hat.png.

  // Đợt AVATAR-TY (Bui 23:01 26/12/2026): avatar góc trái đổi theo nhân
  // vật đã chọn (mã trang phục đang mặc/chân dung lúc tạo, qua
  // GameState.playerPortraitCode), không ép cứng mặt Hà Nhân nữa.
  // Save cũ/Hà Nhân gốc không có mã -> null, lùi về mặt Hà Nhân như cũ.
  function portraitUrlForPlayer(p) {
    if (!p) return null;
    var code = (stateAPI && stateAPI.playerPortraitCode)
      ? stateAPI.playerPortraitCode(p)
      : (p.portrait || null);
    if (!code) return null;
    if (typeof window !== 'undefined' && window.GamePortraits &&
        window.GamePortraits.getPortrait && window.GamePortraits.getPortrait(code)) {
      return window.GamePortraits.portraitUrl(code);
    }
    return 'assets/portraits/' + code + '.png';
  }

  // Đợt AVATAR-TY: đổi xưng hô thoại/mô tả theo giới tính nhân vật
  // (nữ: "tỷ tỷ" thay "ca ca") qua GameState.adaptTextForPlayer.
  function adaptForPlayer(text) {
    if (stateAPI && stateAPI.adaptTextForPlayer) {
      return stateAPI.adaptTextForPlayer(player, text);
    }
    return text;
  }

  function refreshPortraitHat() {
    var el = document.getElementById('hud-portrait');
    if (!el || !player) return;
    var pUrl = portraitUrlForPlayer(player);
    if (pUrl) {
      el.style.backgroundImage = "url('" + pUrl + "')";
      // Chân dung 512x640 toàn thân: phóng 175% neo đỉnh — mặt rõ, vẫn
      // thấy tóc/vai, không to quá trong ô avatar vừa phải 56x62.
      el.style.backgroundSize = '175% auto';
      el.style.backgroundPosition = '50% 0%';
    } else {
      // Không có mã hình dáng: xóa ghi đè inline để nền CSS mặc định
      // (hanhan-face.png) hiện ra như cũ.
      el.style.backgroundPosition = '';
      el.style.backgroundSize = '';
      el.style.backgroundImage = '';
    }
  }

  function refreshHUD() {
    if (!player) return;
    refreshPortraitHat();
    refreshPetCombatButtons();

    var nameEl = document.getElementById('hud-player-name');
    var realmEl = document.getElementById('hud-player-realm');
    var hpBar = document.getElementById('hud-hp-bar');
    var hpVal = document.getElementById('hud-hp-val');
    var llBar = document.getElementById('hud-linhluc-bar');
    var llVal = document.getElementById('hud-linhluc-val');

    if (nameEl) nameEl.textContent = player.name;
    // Đợt ƯU TIÊN: nhãn trên đầu (HUD) thêm tên đường tu đã chọn.
    if (realmEl) realmEl.textContent = (player.realm || 'Phàm Nhân') + cultivationPathSuffix();

    // Đợt T3: hàng PHẨM KIM ĐAN — chỉ hiện khi đã kết đan (phẩm là thưởng
    // vĩnh viễn của hồ sơ 05C: linh lực tối đa + tu vi nhận theo phẩm).
    var kdRowEl = document.getElementById('char-panel-kimdan-row');
    var kdPhamEl = document.getElementById('char-panel-kimdan-pham');
    var kdPham = (stateAPI && typeof stateAPI.getKimDanPham === 'function') ? stateAPI.getKimDanPham(player) : 0;
    if (kdRowEl && kdPhamEl) {
      if (kdPham >= 1 && typeof window !== 'undefined' && window.GameKimDan && window.GameKimDan.PHAM_NAMES) {
        kdRowEl.style.display = '';
        kdPhamEl.textContent = window.GameKimDan.PHAM_NAMES[kdPham] +
          ' (linh lực tối đa +' + ((kdPham - 1) * 5) + '%, tu vi nhận +' + ((kdPham - 1) * 2) + '%)';
      } else {
        kdRowEl.style.display = 'none';
      }
    }

    var hpPct = Math.max(0, Math.min(100, (player.hp / player.hpMax) * 100));
    var llPct = Math.max(0, Math.min(100, (player.linhLuc / player.linhLucMax) * 100));

    if (hpBar) hpBar.style.width = hpPct + '%';
    if (hpVal) hpVal.textContent = Math.round(player.hp) + ' / ' + player.hpMax;
    if (llBar) llBar.style.width = llPct + '%';
    if (llVal) llVal.textContent = Math.round(player.linhLuc) + ' / ' + player.linhLucMax;

    // Đợt M2: hàng tiền tệ — Linh Thạch hiện "Khóa" trước đêm oán linh;
    // Tiền Đồng hiện khi có tiền hoặc còn khóa.
    var mdHud = (typeof window !== 'undefined') ? window.GameMoDau : null;
    var ltLocked = !!(mdHud && mdHud.isLinhThachLocked(player));
    var ltChip = document.getElementById('hud-linhthach-chip');
    var ltValHud = document.getElementById('hud-linhthach-val');
    if (ltChip && ltValHud) {
      ltValHud.textContent = ltLocked ? 'Khóa' : (player.linhThach || 0);
      if (ltLocked) ltChip.classList.add('locked'); else ltChip.classList.remove('locked');
    }
    var tdChip = document.getElementById('hud-tiendong-chip');
    var tdVal = document.getElementById('hud-tiendong-val');
    if (tdChip && tdVal) {
      tdVal.textContent = player.tienDong || 0;
      if ((player.tienDong || 0) > 0 || ltLocked) tdChip.classList.remove('hidden');
      else tdChip.classList.add('hidden');
    }
    // Đợt M2: chip Hộ Muội — chỉ ở miếu/Tây Lương, đã gặp Linh Nhi, trước cổng.
    var hmChip = document.getElementById('hud-homuoi-chip');
    if (hmChip) {
      var stHud = mdHud ? mdHud.ensureState(player) : null;
      var showHm = !!(stHud && player.quests && player.quests.talked_linhnhi && !stHud.gatePassed &&
        mapData && (mapData.id === 'mieu_hoang' || mapData.id === 'tay-luong'));
      if (showHm) {
        hmChip.classList.remove('hidden');
        var barAn = document.getElementById('homuoi-bar-an');
        var barAm = document.getElementById('homuoi-bar-am');
        var barKhoe = document.getElementById('homuoi-bar-khoe');
        if (barAn) barAn.style.width = (stHud.hoMuoi.anNo || 0) + '%';
        if (barAm) barAm.style.width = (stHud.hoMuoi.am || 0) + '%';
        if (barKhoe) barKhoe.style.width = (stHud.hoMuoi.khoe || 0) + '%';
      } else {
        hmChip.classList.add('hidden');
      }
    }

    // Cập nhật trạng thái phím kỹ năng (linh lực)
    var s1 = document.getElementById('skill-slot-1');
    var s2 = document.getElementById('skill-slot-2');
    if (s1) {
      if (player.linhLuc < 4) s1.classList.add('low-mana');
      else s1.classList.remove('low-mana');
    }
    if (s2) {
      if (player.linhLuc < 6) s2.classList.add('low-mana');
      else s2.classList.remove('low-mana');
    }

    renderRingWidget();
    updateQuestPanel();

    // Đợt LINHME: Cập nhật huy hiệu Thức Ăn Hồi Phục (Food Buff)
    var foodBadge = document.getElementById('hud-food-buff');
    if (foodBadge) {
      var foodApi = (typeof window !== 'undefined') ? window.GameFoodBuff : null;
      var activeBuff = (foodApi && player) ? foodApi.getActiveBuff(player, Date.now()) : null;
      if (activeBuff) {
        foodBadge.classList.remove('hidden');
        var fName = document.getElementById('hud-food-name');
        var fTimer = document.getElementById('hud-food-timer');
        if (fName) fName.textContent = activeBuff.name;
        if (fTimer) fTimer.textContent = activeBuff.timeStr;
        // Đợt UIKIT-INTEGRATE (quyết định 1): icon thật của món ăn trong
        // icons-sheet theo đúng món đang có hiệu lực; mặc định ô (5,5) là
        // icon chung của cả 3 món Cơm/Cháo Linh Mễ trong ITEM_DEFS.
        var fIcon = foodBadge.querySelector('.food-buff-icon');
        if (fIcon) {
          var fDefs = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS : {};
          var fDef = fDefs[activeBuff.foodId] || {};
          var fCol = (typeof fDef.iconCol === 'number') ? fDef.iconCol : 5;
          var fRow = (typeof fDef.iconRow === 'number') ? fDef.iconRow : 5;
          fIcon.style.backgroundPosition = (-fCol * 32) + 'px ' + (-fRow * 32) + 'px';
        }
        foodBadge.title = activeBuff.name + ': +' + activeBuff.hpPerTick + ' HP, +' + activeBuff.mpPerTick + ' MP mỗi ' + activeBuff.tickIntervalSec + 's. Còn lại: ' + activeBuff.timeStr;
      } else {
        foodBadge.classList.add('hidden');
      }
    }
  }

  /**
   * Cập nhật Bảng Nhân Vật & Ngũ Hành (Popup)
   */
  // Đợt PENDING (OUTFITSWAP §2.2): mục đổi trang phục trong bảng nhân vật.
  // Liệt kê các bộ đang sở hữu (danh mục COSTUMES: bộ gốc + 25 mã đồng
  // phục); chọn là đổi hình nhân vật trên map ngay — engine tự nạp lười
  // atlas rồi vẽ bộ mới khi đủ dữ liệu, trước đó vẫn vẽ Hà Nhân.
  // Đổi bộ không đụng trang bị/chỉ số/nhiệm vụ; lựa chọn lưu vào save.
  var lastOutfitPickAt = 0;
  function isOutfitLoading(code) {
    if (!code || code === 'hanhan-live') return false;
    if (typeof window === 'undefined' || !window.CostumeOutfits) return false;
    var CO = window.CostumeOutfits;
    if (typeof CO.isCostumeCode !== 'function' || !CO.isCostumeCode(code)) return false;
    if (typeof CO.isReady !== 'function') return false;
    return !(CO.isReady(code, 'idle') && CO.isReady(code, 'walk'));
  }
  // Đợt OUTFIT-IMG 27/12/2026 (Bui: "Đây là hình văn bản không phải
  // hình trang phục" + "Khung chọn riêng"): trang phục hiện bằng HÌNH
  // toàn thân thật trong khung chọn riêng, không còn nút chữ F01–M10.
  // Đợt OUTFIT-WHEEL 27/12/2026 (Bui: "Thiết kế dạng cuộn chọn cho
  // gọn"): một hình lớn ở giữa + dải hình nhỏ cuộn ngang snap vào
  // tâm; cuộn chỉ xem trước, bấm "Mặc bộ này" mới đổi thật.
  var outfitWheelFilter = 'all';
  var outfitWheelSelected = null;
  var outfitWheelScrollRaf = 0;
  function outfitImageUrl(id) {
    if (id === 'hanhan-live') return 'assets/portraits/hanhan-live.png';
    if (typeof window !== 'undefined' && window.GamePortraits &&
        window.GamePortraits.portraitUrl) return window.GamePortraits.portraitUrl(id);
    return 'assets/portraits/' + id + '.png';
  }
  function outfitDesc(id) {
    if (id === 'hanhan-live') return 'Hà Nhân — bộ gốc';
    if (typeof window !== 'undefined' && window.GamePortraits &&
        window.GamePortraits.getPortrait) {
      var e = window.GamePortraits.getPortrait(id);
      if (e && e.desc) return e.desc;
    }
    return id;
  }
  function ensureOutfitPicker() {
    var picker = document.getElementById('outfit-picker');
    if (picker) return picker;
    picker = document.createElement('div');
    picker.id = 'outfit-picker';
    picker.className = 'modal-overlay outfit-picker-overlay hidden';
    picker.setAttribute('role', 'dialog');
    picker.setAttribute('aria-label', 'Chọn Trang Phục');
    picker.innerHTML =
      '<div class="panel modal-box outfit-picker-box">' +
        '<div class="modal-header">' +
          '<h2 class="modal-title">CHỌN TRANG PHỤC</h2>' +
          '<button id="close-outfit-picker" class="btn-close" type="button" aria-label="Đóng">×</button>' +
        '</div>' +
        '<div class="outfit-picker-current"></div>' +
        '<div class="outfit-wheel-tabs" role="tablist" aria-label="Nhóm trang phục"></div>' +
        '<div class="outfit-wheel-stage">' +
          '<button class="outfit-wheel-arrow outfit-wheel-prev" type="button" aria-label="Bộ trước">‹</button>' +
          '<div class="outfit-wheel-preview"><img alt="" draggable="false"></div>' +
          '<button class="outfit-wheel-arrow outfit-wheel-next" type="button" aria-label="Bộ sau">›</button>' +
        '</div>' +
        '<div class="outfit-wheel-name"></div>' +
        '<div class="outfit-wheel-count"></div>' +
        '<div class="outfit-wheel" tabindex="0" aria-label="Cuộn ngang để chọn trang phục"></div>' +
        '<button class="btn wood outfit-wheel-equip" type="button">Mặc bộ này</button>' +
        '<div class="pillar-note">Vuốt ngang để xem, bấm Mặc để đổi hình.</div>' +
      '</div>';
    document.body.appendChild(picker);
    picker.querySelector('#close-outfit-picker').addEventListener('click', function () {
      picker.classList.add('hidden');
    });
    picker.addEventListener('click', function (ev) {
      if (ev.target === picker) picker.classList.add('hidden');
    });
    return picker;
  }
  function renderOutfitList() {
    var listEl = document.getElementById('char-panel-outfit-list');
    var nameEl = document.getElementById('char-panel-outfit-name');
    if (!listEl || !player || !stateAPI) return;
    var cat = (typeof stateAPI.getOutfitCatalog === 'function') ? stateAPI.getOutfitCatalog() : [];
    var current = (player && player.outfit) ? player.outfit : 'hanhan-live';
    var loading = isOutfitLoading(current) && (Date.now() - lastOutfitPickAt < 20000);
    if (nameEl) nameEl.textContent = outfitDesc(current) + (loading ? ' (đang nạp…)' : '');

    // Trong Bảng Nhân Vật chỉ còn hình bộ đang mặc + nút mở khung riêng.
    listEl.innerHTML = '';
    var cur = document.createElement('div');
    cur.className = 'outfit-current';
    var curImg = document.createElement('img');
    curImg.src = outfitImageUrl(current);
    curImg.alt = outfitDesc(current);
    curImg.draggable = false;
    var curMeta = document.createElement('div');
    curMeta.className = 'outfit-current-meta';
    var curName = document.createElement('b');
    curName.textContent = outfitDesc(current);
    var openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn wood outfit-open-btn';
    openBtn.textContent = 'Chọn Trang Phục';
    openBtn.addEventListener('click', function () {
      outfitWheelSelected = current;
      ensureOutfitPicker().classList.remove('hidden');
      renderOutfitList();
    });
    curMeta.appendChild(curName);
    curMeta.appendChild(openBtn);
    cur.appendChild(curImg);
    cur.appendChild(curMeta);
    listEl.appendChild(cur);

    // Khung chọn riêng dạng cuộn: hình lớn giữa + dải cuộn ngang.
    var picker = ensureOutfitPicker();
    var curLine = picker.querySelector('.outfit-picker-current');
    if (curLine) curLine.textContent = 'Đang mặc: ' + outfitDesc(current) + (loading ? ' (đang nạp…)' : '');

    var owned = cat.filter(function (o) { return o.owned; });
    var filters = [
      { id: 'all', label: 'Tất cả', test: function () { return true; } },
      { id: 'base', label: 'Bộ gốc', test: function (o) { return o.id === 'hanhan-live'; } },
      { id: 'female', label: 'Nữ', test: function (o) { return o.id.charAt(0) === 'F'; } },
      { id: 'male', label: 'Nam', test: function (o) { return o.id.charAt(0) === 'M'; } }
    ];
    var activeFilter = filters.filter(function (f) { return f.id === outfitWheelFilter; })[0] || filters[0];
    var items = owned.filter(activeFilter.test);
    if (!items.length) { items = owned; activeFilter = filters[0]; outfitWheelFilter = 'all'; }
    if (!outfitWheelSelected || !items.some(function (o) { return o.id === outfitWheelSelected; })) {
      outfitWheelSelected = items.some(function (o) { return o.id === current; }) ? current : items[0].id;
    }

    var tabs = picker.querySelector('.outfit-wheel-tabs');
    tabs.innerHTML = '';
    filters.forEach(function (f) {
      var tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'outfit-wheel-tab' + (f.id === activeFilter.id ? ' active' : '');
      tab.textContent = f.label;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', f.id === activeFilter.id ? 'true' : 'false');
      tab.addEventListener('click', function () {
        outfitWheelFilter = f.id;
        outfitWheelSelected = null;
        renderOutfitList();
      });
      tabs.appendChild(tab);
    });

    var wheel = picker.querySelector('.outfit-wheel');
    wheel.innerHTML = '';
    items.forEach(function (o) {
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'outfit-wheel-card' +
        (o.id === outfitWheelSelected ? ' selected' : '') +
        (o.id === current ? ' equipped' : '');
      card.setAttribute('data-outfit', o.id);
      card.setAttribute('aria-label', outfitDesc(o.id));
      card.title = outfitDesc(o.id);
      var img = document.createElement('img');
      img.src = outfitImageUrl(o.id);
      img.alt = outfitDesc(o.id);
      img.loading = 'lazy';
      img.draggable = false;
      var cap = document.createElement('span');
      cap.className = 'outfit-wheel-cap';
      cap.textContent = o.id === current ? 'Đang mặc' : outfitDesc(o.id);
      card.appendChild(img);
      card.appendChild(cap);
      card.addEventListener('click', function () { selectOutfitWheel(o.id, true); });
      wheel.appendChild(card);
    });

    function selectedIndex() {
      for (var i = 0; i < items.length; i++) if (items[i].id === outfitWheelSelected) return i;
      return 0;
    }
    function paintOutfitWheel() {
      var idx = selectedIndex();
      var sel = items[idx];
      if (!sel) return;
      var preview = picker.querySelector('.outfit-wheel-preview img');
      if (preview.getAttribute('src') !== outfitImageUrl(sel.id)) preview.src = outfitImageUrl(sel.id);
      preview.alt = outfitDesc(sel.id);
      picker.querySelector('.outfit-wheel-name').textContent = outfitDesc(sel.id);
      picker.querySelector('.outfit-wheel-count').textContent =
        (idx + 1) + ' / ' + items.length + (sel.id === current ? ' · đang mặc' : '');
      var equip = picker.querySelector('.outfit-wheel-equip');
      equip.textContent = sel.id === current ? 'Đang mặc bộ này' : 'Mặc bộ này';
      equip.disabled = sel.id === current;
      wheel.querySelectorAll('.outfit-wheel-card').forEach(function (card) {
        card.classList.toggle('selected', card.getAttribute('data-outfit') === sel.id);
      });
      picker.querySelector('.outfit-wheel-prev').disabled = idx <= 0;
      picker.querySelector('.outfit-wheel-next').disabled = idx >= items.length - 1;
    }
    function centerOutfitWheel(smooth) {
      var card = wheel.querySelector('[data-outfit="' + outfitWheelSelected + '"]');
      if (!card) return;
      var wheelRect = wheel.getBoundingClientRect();
      var cardRect = card.getBoundingClientRect();
      var left = wheel.scrollLeft + (cardRect.left - wheelRect.left) -
        (wheel.clientWidth - card.offsetWidth) / 2;
      if (wheel.scrollTo) wheel.scrollTo({ left: left, behavior: smooth ? 'smooth' : 'auto' });
      else wheel.scrollLeft = left;
    }
    function selectOutfitWheel(id, center) {
      if (!items.some(function (o) { return o.id === id; })) return;
      outfitWheelSelected = id;
      paintOutfitWheel();
      if (center) centerOutfitWheel(true);
    }
    function stepOutfitWheel(delta) {
      var idx = Math.max(0, Math.min(items.length - 1, selectedIndex() + delta));
      selectOutfitWheel(items[idx].id, true);
    }

    picker.querySelector('.outfit-wheel-prev').onclick = function () { stepOutfitWheel(-1); };
    picker.querySelector('.outfit-wheel-next').onclick = function () { stepOutfitWheel(1); };
    wheel.onkeydown = function (ev) {
      if (ev.key === 'ArrowLeft') { ev.preventDefault(); stepOutfitWheel(-1); }
      if (ev.key === 'ArrowRight') { ev.preventDefault(); stepOutfitWheel(1); }
    };
    wheel.onscroll = function () {
      if (outfitWheelScrollRaf) return;
      outfitWheelScrollRaf = requestAnimationFrame(function () {
        outfitWheelScrollRaf = 0;
        var wheelRect = wheel.getBoundingClientRect();
        var center = wheelRect.left + wheelRect.width / 2;
        var best = null, bestDist = Infinity;
        wheel.querySelectorAll('.outfit-wheel-card').forEach(function (card) {
          var rect = card.getBoundingClientRect();
          var dist = Math.abs((rect.left + rect.width / 2) - center);
          if (dist < bestDist) { bestDist = dist; best = card; }
        });
        if (best && best.getAttribute('data-outfit') !== outfitWheelSelected) {
          outfitWheelSelected = best.getAttribute('data-outfit');
          paintOutfitWheel();
        }
      });
    };
    picker.querySelector('.outfit-wheel-equip').onclick = function () {
      var id = outfitWheelSelected;
      if (!id || id === current) return;
      var ok = false;
      try { ok = (typeof stateAPI.setPlayerOutfit === 'function') ? stateAPI.setPlayerOutfit(player, id) : false; } catch (e) { ok = false; }
      if (!ok) { if (typeof showToast === 'function') { try { showToast('Không đổi được trang phục này.'); } catch (e2) {} } return; }
      lastOutfitPickAt = Date.now();
      if (window.CostumeOutfits && typeof window.CostumeOutfits.ensureCode === 'function') {
        try { window.CostumeOutfits.ensureCode(id); } catch (e) {}
      }
      try { if (typeof stateAPI.savePlayer === 'function') stateAPI.savePlayer(player); } catch (e) {}
      if (typeof refreshHUD === 'function') { try { refreshHUD(); } catch (e) {} }
      renderOutfitList();
      pollOutfitReady(id);
    };

    paintOutfitWheel();
    // Căn thẻ đang chọn vào tâm sau khi khung hiện (lúc ẩn clientWidth=0).
    requestAnimationFrame(function () { centerOutfitWheel(false); });
  }
  // Sau khi chọn mã đồng phục: chờ atlas nạp đủ rồi vẽ lại dấu "đang mặc"
  // (tới lúc đó engine vẫn vẽ Hà Nhân — không chặn người chơi).
  var outfitPollTimer = null;
  function pollOutfitReady(code) {
    if (typeof window === 'undefined' || !window.CostumeOutfits) return;
    if (outfitPollTimer) { clearInterval(outfitPollTimer); outfitPollTimer = null; }
    var tries = 0;
    outfitPollTimer = setInterval(function () {
      tries++;
      var panel = document.getElementById('char-panel');
      var panelOpen = !!(panel && !panel.classList.contains('hidden'));
      if (!isOutfitLoading(code) || tries > 50 || !panelOpen) {
        clearInterval(outfitPollTimer);
        outfitPollTimer = null;
        if (panelOpen) renderOutfitList();
      }
    }, 300);
  }

  function updateCharPanelContent() {
    if (!player || !stateAPI) return;

    var nameEl = document.getElementById('char-panel-name');
    var realmEl = document.getElementById('char-panel-realm');
    var harmonyEl = document.getElementById('char-panel-harmony');

    if (nameEl) nameEl.textContent = player.name;
    // Đợt ƯU TIÊN: Bảng Nhân Vật thêm tên đường tu đã chọn.
    if (realmEl) realmEl.textContent = (player.realm || 'Phàm Nhân') + cultivationPathSuffix();

    // Đợt AVATAR-TY: chân dung Bảng Nhân Vật theo nhân vật đã chọn
    // (cùng mã với avatar HUD góc trái); không có mã thì mặt Hà Nhân.
    // Ẩn nhãn mã chân dung (không hiện "F04").
    var portraitWrap = document.getElementById('char-panel-portrait-wrap');
    var portraitEl = document.getElementById('char-panel-portrait');
    var portraitCodeEl = document.getElementById('char-panel-portrait-code');
    if (portraitWrap) {
      portraitWrap.classList.remove('hidden');
      if (portraitEl) {
        portraitEl.style.backgroundImage = "url('" +
          (portraitUrlForPlayer(player) || 'assets/chars/hanhan-face.png') + "')";
      }
      if (portraitCodeEl) portraitCodeEl.style.display = 'none';
    }

    // Đợt T3: hàng PHẨM KIM ĐAN trong Bảng Nhân Vật (cùng khối ở refreshHUD).
    var kdRowEl2 = document.getElementById('char-panel-kimdan-row');
    var kdPhamEl2 = document.getElementById('char-panel-kimdan-pham');
    var kdPham2 = (stateAPI && typeof stateAPI.getKimDanPham === 'function') ? stateAPI.getKimDanPham(player) : 0;
    if (kdRowEl2 && kdPhamEl2) {
      if (kdPham2 >= 1 && typeof window !== 'undefined' && window.GameKimDan && window.GameKimDan.PHAM_NAMES) {
        kdRowEl2.style.display = '';
        kdPhamEl2.textContent = window.GameKimDan.PHAM_NAMES[kdPham2] +
          ' (linh lực tối đa +' + ((kdPham2 - 1) * 5) + '%, tu vi nhận +' + ((kdPham2 - 1) * 2) + '%)';
      } else {
        kdRowEl2.style.display = 'none';
      }
    }

    var harmony = stateAPI.harmonyOf(player.paths);
    if (harmonyEl) harmonyEl.textContent = harmony;

    // Tu vi 5 trụ
    var p = player.paths || {};
    var tuviTho = document.getElementById('tuvi-tho');
    var tuviKim = document.getElementById('tuvi-kim');
    var tuviHoa = document.getElementById('tuvi-hoa');
    var tuviThuy = document.getElementById('tuvi-thuy');
    var tuviMoc = document.getElementById('tuvi-moc');

    // Đợt T1: hiện kèm TRẦN MỐC hiện tại của từng đường và dấu ĐẦY TRẦN khi
    // đường đã chạm trần (tu vi không tăng thêm cho tới khi đột phá tiểu mốc).
    var mocCapNow = (stateAPI && stateAPI.getMocCap) ? stateAPI.getMocCap(player) : null;
    var tuviText = function (v) {
      var val = v || 0;
      if (mocCapNow === null) return '' + val;
      return val + ' / ' + mocCapNow + (val >= mocCapNow ? ' — ĐẦY TRẦN' : '');
    };
    if (tuviTho) tuviTho.textContent = tuviText(p.tho && p.tho.tuVi);
    if (tuviKim) tuviKim.textContent = tuviText(p.kim && p.kim.tuVi);
    if (tuviHoa) tuviHoa.textContent = tuviText(p.hoa && p.hoa.tuVi);
    if (tuviThuy) tuviThuy.textContent = tuviText(p.thuy && p.thuy.tuVi);
    if (tuviMoc) tuviMoc.textContent = tuviText(p.moc && p.moc.tuVi);

    // Chỉ số phái sinh (gồm cả trang bị đang mặc — khớp công thức chiến đấu của engine)
    // Đợt P2AFIX: truyền player (kèm phẩm Kim Đan kdPham2 đã tính ở trên) để
    // linhLucMax hiện khớp player.linhLucMax thật (gồm bonus kinh mạch).
    var stats = stateAPI.deriveStats(player.paths, player.equipment, kdPham2, player);
    var statHp = document.getElementById('stat-hpmax');
    var statLl = document.getElementById('stat-llmax');
    var statAtk = document.getElementById('stat-atk');
    var statDef = document.getElementById('stat-def');
    var statCrit = document.getElementById('stat-crit');
    var statRegen = document.getElementById('stat-regen');

    if (statHp) statHp.textContent = stats.hpMax;
    if (statLl) statLl.textContent = stats.linhLucMax;
    if (statAtk) statAtk.textContent = stats.attack;
    if (statDef) statDef.textContent = stats.defense;
    if (statCrit) statCrit.textContent = stats.critRate + '%';
    if (statRegen) statRegen.textContent = stats.regenRate + ' /s';

    // Đợt 2: Soft caps & Lượt hồi sinh
    var dateKey = new Date().toISOString().slice(0, 10);
    var daily = (player.daily && player.daily[dateKey]) || {};
    var farmTuVi = daily.farmTuVi || 0;
    var farmLt = daily.farmLinhThach || 0;
    var revival = player.revivalPool !== undefined ? player.revivalPool : 5;

    var tvEl = document.getElementById('char-panel-farm-tuvi');
    var ltEl = document.getElementById('char-panel-farm-lt');
    var rvEl = document.getElementById('char-panel-revival-pool');

    if (tvEl) tvEl.textContent = farmTuVi + ' / 65';
    // Đợt T1: mẫu số là TRẦN LINH THẠCH NGÀY THEO CẢNH GIỚI (hồ sơ 50 §7:
    // 300/1.200/4.000/12.000/30.000) — trước đây ghi cứng 300 ở mọi cảnh giới.
    if (ltEl) ltEl.textContent = farmLt + ' / ' + ((stateAPI && stateAPI.getLinhThachDailyCap) ? stateAPI.getLinhThachDailyCap(player) : 300);
    if (rvEl) rvEl.textContent = revival + ' / 5';

    // Đợt K2: tỉ lệ Hài Hòa HH + trạng thái Liên Hoàn (chỉ hiển thị)
    var hhEl = document.getElementById('char-panel-hh');
    var lhEl = document.getElementById('char-panel-lienhoan');
    if (stateAPI && stateAPI.harmonyRatio) {
      var hhNow = stateAPI.harmonyRatio(player.paths);
      if (hhEl) hhEl.textContent = Math.round(hhNow * 100) + '%';
      if (lhEl) {
        var lhState = (window.GameEngine && window.GameEngine.getLienHoan) ? window.GameEngine.getLienHoan() : null;
        if (hhNow >= 0.8) {
          lhEl.textContent = 'Đang kích hoạt' + (lhState && lhState.stacks > 0 ? ' — chuỗi ×' + Math.min(lhState.stacks, 5) : '');
        } else {
          lhEl.textContent = 'Chưa kích hoạt (cần HH ≥ 80%)';
        }
      }
    }

    renderSkillBook();
    renderOutfitList();
    if (typeof window !== 'undefined' && window.GameP2F && window.GameP2F.refreshTitle && player) {
      try { window.GameP2F.refreshTitle(player); } catch (e) {}
    }
  }

  /**
   * Đợt K2 — Sổ Chiêu: dựng thẳng từ registry kỹ năng (nguồn sự thật duy
   * nhất). Mọi họ đều hiện; chiêu chưa mở hiện rõ điều kiện mở; chiêu đã
   * mở hiện phím trong đội hình và nút tung chiêu (đi qua đúng một đường
   * engine.castSkill như phím số).
   */
  function renderSkillBook() {
    var host = document.getElementById('skill-book');
    if (!host) return;
    var SK = (typeof window !== 'undefined') ? window.GameSkills : null;
    if (!SK || !player) { host.innerHTML = ''; return; }
    var pathNames = { kim: 'Kim', moc: 'Mộc', thuy: 'Thủy', hoa: 'Hỏa', tho: 'Thổ' };
    var groups = [
      { fam: 'kim', title: 'Họ Kim' },
      { fam: 'moc', title: 'Họ Mộc' },
      { fam: 'thuy', title: 'Họ Thủy' },
      { fam: 'hoa', title: 'Họ Hỏa' },
      { fam: 'tho', title: 'Họ Thổ' },
      { fam: 'hop-kich', title: 'Họ Hợp Kích' },
      { fam: 'vo-hoc', title: 'Võ Học Tay Không' },
      // Đợt ƯU TIÊN: 3 đường tu (chọn sau Trúc Cơ).
      { fam: 'kiem-tu', title: 'Đường Kiếm Tu' },
      { fam: 'phap-tu', title: 'Đường Pháp Tu' },
      { fam: 'the-tu', title: 'Đường Thể Tu' },
      { fam: 'co-ban', title: 'Cơ Bản' }
    ];
    // Đợt ƯU TIÊN: đội hình 8 ô đổi theo đường tu đã chọn.
    var loadout = SK.getLoadout(player);
    var all = SK.listSkills();
    var html = '';
    for (var g = 0; g < groups.length; g++) {
      var fam = groups[g].fam;
      var inFam = [];
      for (var a = 0; a < all.length; a++) if (all[a].family === fam) inFam.push(all[a]);
      if (!inFam.length) continue;
      html += '<div class="sb-group"><div class="sb-group-title">' + groups[g].title + '</div>';
      for (var s = 0; s < inFam.length; s++) {
        var d = inFam[s];
        var lang = SK.elementLang(SK.elementOf(d));
        var unlocked = SK.isUnlocked(d, player);
        var slotIdx = -1;
        for (var l = 0; l < loadout.length; l++) if (loadout[l] && loadout[l].id === d.id) slotIdx = l;
        var meta = [];
        if (d.thuc) meta.push('Thức ' + d.thuc);
        if (d.cost && d.cost.amount) meta.push('Tốn ' + d.cost.amount + ' linh lực');
        if (typeof d.cooldown === 'number') meta.push('Hồi ' + String(d.cooldown).replace('.', ',') + ' giây');
        if (d.range) meta.push('Tầm ' + d.range);
        var stateHtml;
        if (unlocked) {
          // Đợt ƯU TIÊN: chiêu bị động không có nút tung — luôn hiệu lực.
          stateHtml = '<span class="sb-open">Đã mở</span>' +
            (slotIdx >= 0 ? ' <span class="sb-key">Phím ' + (slotIdx + 1) + '</span>' : '') +
            (d.passive ? ' <span class="sb-open">Bị động — luôn hiệu lực</span>' :
              (d.delivery !== 'melee' ? ' <button type="button" class="sb-cast" data-skill="' + d.id + '">Tung chiêu</button>' : ''));
        } else if (d.unlock && d.unlock.type === 'cultivationPath') {
          // Đợt ƯU TIÊN: chiêu đường tu — mở khi chọn (hoặc kiêm tu) đường đó.
          var dtName = (window.GameDuongTu && window.GameDuongTu.pathName) ? window.GameDuongTu.pathName(d.unlock.path) : d.unlock.path;
          stateHtml = '<span class="sb-lock">Khóa — cần chọn đường ' + dtName + ' (sau Trúc Cơ, qua Nghi Lễ Chọn Đường)</span>';
        } else if (d.unlock && d.unlock.type === 'harmony') {
          var hhCur = SK.harmonyRatioOf(player.paths);
          stateHtml = '<span class="sb-lock">Khóa — cần Hài Hòa ≥ ' + String(d.unlock.min).replace('.', ',') +
            ' (hiện tại ' + String(Math.round(hhCur * 100) / 100).replace('.', ',') + ')</span>';
        } else if (d.unlock && d.unlock.type === 'pathTuVi') {
          var cur = (player.paths && player.paths[d.unlock.path]) ? (player.paths[d.unlock.path].tuVi || 0) : 0;
          stateHtml = '<span class="sb-lock">Khóa — cần tu vi ' + (pathNames[d.unlock.path] || d.unlock.path) +
            ' ≥ ' + d.unlock.min + ' (hiện tại ' + cur + ')</span>';
        } else {
          stateHtml = '<span class="sb-lock">Khóa</span>';
        }
        html += '<div class="sb-row' + (unlocked ? '' : ' sb-locked') + '">' +
          '<span class="sb-chip" style="background:' + lang.glow + ';border-color:' + lang.deep + '"></span>' +
          '<div class="sb-main"><div class="sb-name">' + d.name +
          (d.provisional ? ' <span class="sb-prov">số tạm theo khuôn chiêu chứng</span>' : '') + '</div>' +
          '<div class="sb-meta">' + meta.join(' · ') + '</div>' +
          '<div class="sb-desc">' + (d.desc || '') + '</div></div>' +
          '<div class="sb-state">' + stateHtml + '</div></div>';
      }
      html += '</div>';
    }
    host.innerHTML = html;
    var btns = host.querySelectorAll('.sb-cast');
    for (var b = 0; b < btns.length; b++) {
      btns[b].addEventListener('click', function () {
        var id = this.getAttribute('data-skill');
        var panel = document.getElementById('char-panel');
        if (panel) panel.classList.add('hidden');
        if (window.GameEngine && window.GameEngine.castSkill) window.GameEngine.castSkill(id);
      });
    }
  }

  /* ==================================================================
   * Đợt SKILL-EQUIP-UI — tấm Trang Bị Skill (bám ảnh mẫu tutienpixel).
   * Mở từ nút "Trang Bị Skill" trong mục Sổ Chiêu của Bảng Nhân Vật.
   * Tấm bên phải trên PC / tấm dưới trên điện thoại — map + nhân vật vẫn
   * thấy được, không phải modal toàn màn hình. Tương tác 2 bước (bấm chiêu
   * trong danh sách → bấm ô để gắn) vì điện thoại không kéo-thả tin cậy.
   * Mọi thay đổi lưu save ngay + refreshSkillSlots() để 8 ô ngoài map
   * đổi theo ngay (vòng cung điện thoại + dải ngang PC).
   * ================================================================== */
  var equipSel = { skillId: null, slotIdx: -1 };

  function skillEquipIds() {
    var SK = window.GameSkills;
    if (!SK || !player) return [null, null, null, null, null, null, null, null];
    return SK.effectiveLoadoutIds(player);
  }

  function openSkillEquip() {
    var panel = document.getElementById('char-panel');
    if (panel) panel.classList.add('hidden');
    equipSel = { skillId: null, slotIdx: -1 };
    renderSkillEquip();
    var sheet = document.getElementById('skill-equip-panel');
    if (sheet) sheet.classList.remove('hidden');
  }

  function closeSkillEquip() {
    var sheet = document.getElementById('skill-equip-panel');
    if (sheet) sheet.classList.add('hidden');
    equipSel = { skillId: null, slotIdx: -1 };
  }

  function skillEquipSaveAndRefresh() {
    if (stateAPI && stateAPI.savePlayer && player) stateAPI.savePlayer(player);
    refreshSkillSlots();
  }

  function skillEquipPlace(skillId, slotIdx) {
    var SK = window.GameSkills;
    if (!SK || !player) return;
    var ids = SK.effectiveLoadoutIds(player).slice();
    var oldIdx = ids.indexOf(skillId);
    if (oldIdx >= 0) ids[oldIdx] = null;
    ids[slotIdx] = skillId;
    SK.setCustomLoadout(player, ids);
    skillEquipSaveAndRefresh();
  }

  function skillEquipRemove(slotIdx) {
    var SK = window.GameSkills;
    if (!SK || !player) return;
    var ids = SK.effectiveLoadoutIds(player).slice();
    ids[slotIdx] = null;
    SK.setCustomLoadout(player, ids);
    skillEquipSaveAndRefresh();
  }

  function skillEquipReset() {
    var SK = window.GameSkills;
    if (!SK || !player) return;
    SK.resetCustomLoadout(player);
    skillEquipSaveAndRefresh();
  }

  function skillEquipDetailHtml(def, note) {
    if (!def) return '<div class="seq-detail-empty">Chọn một chiêu trong danh sách, rồi bấm vào ô 1–8 để trang bị. Bấm ô đã gắn để xem chiêu trong ô và tháo ra.</div>';
    var meta = [];
    if (def.cost && def.cost.amount) meta.push('Tốn ' + def.cost.amount + ' linh lực');
    if (typeof def.cooldown === 'number') meta.push('Hồi ' + String(def.cooldown).replace('.', ',') + ' giây');
    if (def.range) meta.push('Tầm ' + def.range);
    if (def.passive) meta.push('Bị động — luôn hiệu lực');
    return '<div class="seq-detail-name">' + def.name + '</div>' +
      '<div class="seq-detail-meta">' + meta.join(' · ') + '</div>' +
      '<div class="seq-detail-desc">' + (def.desc || '') + '</div>' +
      (note ? '<div class="seq-detail-note">' + note + '</div>' : '');
  }

  function renderSkillEquip() {
    var host = document.getElementById('skill-equip-panel');
    if (!host) return;
    var SK = window.GameSkills;
    if (!SK || !player) return;
    var ids = skillEquipIds();
    var all = SK.listSkills();
    var pathNames = { kim: 'Kim', moc: 'Mộc', thuy: 'Thủy', hoa: 'Hỏa', tho: 'Thổ' };

    // Đầu tấm: chân dung đã chọn lúc tạo nhân vật (đợt này hiện chân dung
    // đã chọn; chưa chọn/mã lạ thì mặt Hà Nhân mặc định).
    var portraitEl = document.getElementById('seq-portrait');
    if (portraitEl) {
      var pUrl = portraitUrlForPlayer(player);
      portraitEl.style.backgroundImage = "url('" + (pUrl || 'assets/chars/hanhan-face.png') + "')";
    }
    var nameEl = document.getElementById('seq-name');
    if (nameEl) nameEl.textContent = player.name || 'Hà Nhân';
    var realmEl = document.getElementById('seq-realm');
    if (realmEl) realmEl.textContent = player.realm || 'Phàm Nhân';
    var pathEl = document.getElementById('seq-path');
    if (pathEl) {
      var dt = window.GameDuongTu;
      pathEl.textContent = player.cultivationPath
        ? ('Đường ' + ((dt && dt.pathName) ? dt.pathName(player.cultivationPath) : player.cultivationPath))
        : 'Chưa chọn đường';
    }

    // Lưới 8 ô đánh số 1–8, 2 cột × 4 hàng như ảnh mẫu.
    var grid = document.getElementById('seq-grid');
    if (grid) {
      var gh = '';
      for (var i = 0; i < 8; i++) {
        var def = ids[i] ? SK.getSkill(ids[i]) : null;
        var selCls = (equipSel.slotIdx === i) ? ' seq-slot-sel' : '';
        gh += '<button type="button" class="seq-slot' + (def ? '' : ' seq-slot-empty') + selCls + '" data-slot="' + i + '">' +
          '<span class="seq-slot-num">' + (i + 1) + '</span>' +
          (def ? '<span class="seq-slot-icon skill-icon ' + def.icon + '"></span>' : '<span class="seq-slot-icon seq-slot-icon-empty"></span>') +
          '<span class="seq-slot-name">' + (def ? (def.shortName || def.name) : 'Trống') + '</span></button>';
      }
      grid.innerHTML = gh;
      var slots = grid.querySelectorAll('.seq-slot');
      for (var s = 0; s < slots.length; s++) {
        slots[s].addEventListener('click', function () {
          var idx = parseInt(this.getAttribute('data-slot'), 10);
          var curIds = skillEquipIds();
          var curDef = curIds[idx] ? SK.getSkill(curIds[idx]) : null;
          if (equipSel.skillId) {
            var pick = SK.getSkill(equipSel.skillId);
            if (!pick) { equipSel.skillId = null; renderSkillEquip(); return; }
            skillEquipPlace(equipSel.skillId, idx);
            showToast('Đã gắn ' + pick.name + ' vào ô ' + (idx + 1) + '.');
            equipSel = { skillId: null, slotIdx: -1 };
            renderSkillEquip();
          } else if (curDef) {
            equipSel.slotIdx = idx;
            equipSel.skillId = null;
            renderSkillEquip();
          } else {
            showToast('Ô ' + (idx + 1) + ' đang trống — chọn một chiêu trong danh sách rồi bấm vào ô để trang bị.');
          }
        });
      }
    }

    // Nút Tháo / Đặt lại.
    var rmBtn = document.getElementById('seq-btn-remove');
    if (rmBtn) {
      var canRemove = equipSel.slotIdx >= 0 && ids[equipSel.slotIdx];
      rmBtn.disabled = !canRemove;
      rmBtn.onclick = function () {
        if (equipSel.slotIdx < 0 || !ids[equipSel.slotIdx]) return;
        var gone = SK.getSkill(ids[equipSel.slotIdx]);
        skillEquipRemove(equipSel.slotIdx);
        showToast('Đã tháo ' + (gone ? gone.name : 'chiêu') + ' khỏi ô ' + (equipSel.slotIdx + 1) + '.');
        equipSel = { skillId: null, slotIdx: -1 };
        renderSkillEquip();
      };
    }
    var rsBtn = document.getElementById('seq-btn-reset');
    if (rsBtn) {
      rsBtn.onclick = function () {
        skillEquipReset();
        equipSel = { skillId: null, slotIdx: -1 };
        showToast('Đã về đội hình mặc định.');
        renderSkillEquip();
      };
    }

    // Vùng chi tiết.
    var detail = document.getElementById('seq-detail');
    if (detail) {
      if (equipSel.skillId) {
        var pickDef = SK.getSkill(equipSel.skillId);
        var eq = pickDef ? SK.isEquipable(pickDef, player) : { ok: false, reason: '' };
        detail.innerHTML = skillEquipDetailHtml(pickDef, eq.ok
          ? 'Đã chọn chiêu này — bấm vào một ô 1–8 để gắn.'
          : (eq.reason || 'Chiêu này chưa gắn được.'));
      } else if (equipSel.slotIdx >= 0 && ids[equipSel.slotIdx]) {
        var slotDef = SK.getSkill(ids[equipSel.slotIdx]);
        detail.innerHTML = skillEquipDetailHtml(slotDef, 'Đang chọn ô ' + (equipSel.slotIdx + 1) + ' — bấm "Tháo" để gỡ chiêu khỏi ô.');
      } else {
        detail.innerHTML = skillEquipDetailHtml(null, null);
      }
    }

    // Danh sách chiêu theo họ (như Sổ Chiêu): icon thật + tên + phí/hồi
    // chiêu; chưa mở mờ + ghi điều kiện; bị động/Đánh thường không gắn được.
    var groups = [
      { fam: 'kim', title: 'Họ Kim' },
      { fam: 'moc', title: 'Họ Mộc' },
      { fam: 'thuy', title: 'Họ Thủy' },
      { fam: 'hoa', title: 'Họ Hỏa' },
      { fam: 'tho', title: 'Họ Thổ' },
      { fam: 'hop-kich', title: 'Họ Hợp Kích' },
      { fam: 'vo-hoc', title: 'Võ Học Tay Không' },
      { fam: 'kiem-tu', title: 'Đường Kiếm Tu' },
      { fam: 'phap-tu', title: 'Đường Pháp Tu' },
      { fam: 'the-tu', title: 'Đường Thể Tu' },
      { fam: 'co-ban', title: 'Cơ Bản' }
    ];
    var list = document.getElementById('seq-list');
    if (list) {
      var lh = '';
      for (var g = 0; g < groups.length; g++) {
        var inFam = [];
        for (var a = 0; a < all.length; a++) if (all[a].family === groups[g].fam) inFam.push(all[a]);
        if (!inFam.length) continue;
        lh += '<div class="seq-group"><div class="seq-group-title">' + groups[g].title + '</div>';
        for (var s2 = 0; s2 < inFam.length; s2++) {
          var d = inFam[s2];
          var eq2 = SK.isEquipable(d, player);
          var slotOfD = ids.indexOf(d.id);
          var meta2 = [];
          if (d.cost && d.cost.amount) meta2.push(d.cost.amount + ' LL');
          if (typeof d.cooldown === 'number') meta2.push('Hồi ' + String(d.cooldown).replace('.', ',') + 's');
          if (d.range) meta2.push('Tầm ' + d.range);
          var stateTxt;
          if (d.id === 'basic') stateTxt = 'Đánh thường — luôn có sẵn';
          else if (d.passive) stateTxt = 'Bị động — luôn hiệu lực';
          else if (!eq2.ok) stateTxt = eq2.reason;
          else stateTxt = 'Đã mở' + (slotOfD >= 0 ? ' · Ô ' + (slotOfD + 1) : '');
          lh += '<div class="seq-item' + (eq2.ok ? '' : ' seq-item-locked') +
            (equipSel.skillId === d.id ? ' seq-item-sel' : '') +
            (slotOfD >= 0 ? ' seq-item-equipped' : '') + '" data-skill="' + d.id + '">' +
            '<span class="seq-item-icon skill-icon ' + d.icon + '"></span>' +
            '<div class="seq-item-main"><div class="seq-item-name">' + d.name + '</div>' +
            '<div class="seq-item-meta">' + meta2.join(' · ') + '</div></div>' +
            '<div class="seq-item-state">' + stateTxt + '</div></div>';
        }
        lh += '</div>';
      }
      list.innerHTML = lh;
      var items = list.querySelectorAll('.seq-item');
      for (var it = 0; it < items.length; it++) {
        items[it].addEventListener('click', function () {
          var id = this.getAttribute('data-skill');
          var d2 = SK.getSkill(id);
          if (!d2) return;
          var eq3 = SK.isEquipable(d2, player);
          equipSel.skillId = id;
          equipSel.slotIdx = -1;
          if (!eq3.ok) showToast(eq3.reason);
          renderSkillEquip();
        });
      }
    }
  }

  // Đợt 6: tiến độ dạng x/y cho từng bước chuỗi chính (đọc thẳng trạng thái người chơi)
  function weakestTuViOf() {
    if (!player || !player.paths) return 0;
    var keys = ['kim', 'moc', 'thuy', 'hoa', 'tho'];
    var min = Infinity;
    for (var i = 0; i < keys.length; i++) {
      var v = (player.paths[keys[i]] && player.paths[keys[i]].tuVi) || 0;
      if (v < min) min = v;
    }
    return isFinite(min) ? min : 0;
  }

  function mainStageProgressText(info) {
    if (!info || !player) return '';
    var q = player.quests || {};
    switch (info.mainStage) {
      case 1: return 'đường yếu nhất ' + weakestTuViOf() + '/30 tu vi';
      case 2: return (q.nhenKills || 0) + '/3';
      case 3: return (stateAPI && stateAPI.hasItemInBag(player, 'nguyen-tinh-moc', 1)) ? 'đã có Nguyên Tinh Mộc' : 'chưa có Nguyên Tinh Mộc';
      case 4: return 'đường yếu nhất ' + weakestTuViOf() + '/300 tu vi';
      case 5: return (q.bangXaKills || 0) + '/4';
      case 6: {
        var hasNT = stateAPI && stateAPI.hasItemInBag(player, 'nguyen-tinh-thuy', 1);
        var hasBT = stateAPI && stateAPI.hasItemInBag(player, 'bang-tuy', 1);
        return 'Nguyên Tinh Thủy ' + (hasNT ? 'đủ' : 'thiếu') + ' · Băng Tủy ' + (hasBT ? 'đủ' : 'thiếu');
      }
      case 7: return 'đường yếu nhất ' + weakestTuViOf() + '/600 tu vi';
      case 8: {
        if (!stateAPI || !stateAPI.countItemInBag) return '';
        return 'Linh Chi ' + stateAPI.countItemInBag(player, 'linh-chi-rung') + '/3 · Băng Tủy ' + stateAPI.countItemInBag(player, 'bang-tuy') + '/1 · Hỏa Tinh ' + stateAPI.countItemInBag(player, 'hoa-tinh-tho') + '/2 · Linh Thạch ' + (player.linhThach || 0) + '/200';
      }
      case 9: return 'đường yếu nhất ' + weakestTuViOf() + '/900 tu vi';
      default: return '';
    }
  }

  /**
   * Cập nhật Bảng theo dõi nhiệm vụ
   */
  function updateQuestPanel() {
    if (!player || !mapData) return;

    syncAutoPathButton();

    var titleEl = document.getElementById('quest-title');
    var descEl = document.getElementById('quest-desc');
    var distEl = document.getElementById('quest-dist');
    var q = player.quests || {};
    var sectStage = (q.sectStage !== undefined) ? q.sectStage : 0;

    var mapNames = {
      mieu_hoang: 'Miếu Hoang',
      'tay-luong': 'Thành Tây Lương',
      'rung-doc': 'Rừng Độc Thanh Tụy',
      'tong-mon': 'Tông Môn',
      'dai-dien': 'Đại Điện',
      'son-coc': 'Sơn Cốc',
      'dai-truyen-tong': 'Đài Truyền Tống',
      'vinh-ngu-dinh': 'Vịnh Ngư Đình',
      'ho-bang': 'Hồ Băng Hàn Kính',
      'mo-lua': 'Mỏ Lửa Xích Diệm',
      'hoang-mac': 'Hoang Mạc Hoàng Sa',
      'kiem-trung': 'Kiếm Trủng Huyền Thiết',
      'bi-canh-ngu-hanh': 'Bí Cảnh Ngũ Hành'
    };

    var targetInfo = (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.getQuestTargetInfo) ? window.GameEngine.getQuestTargetInfo() : null;

    if (!q.talked_linhnhi) {
      if (titleEl) titleEl.textContent = 'Nói chuyện với Linh Nhi';
      if (descEl) {
        descEl.textContent = 'Linh Nhi đang đợi ở trước miếu hoang.';
        descEl.classList.remove('greyed');
      }
    } else if (targetInfo && targetInfo.stepId && targetInfo.stepId.indexOf('modau_') === 0) {
      // Đợt M2: bước mở đầu / tuyến giả mạo tông chủ — tên + mô tả từ module.
      if (titleEl) titleEl.textContent = targetInfo.title || 'Nhiệm vụ mở đầu';
      if (descEl) {
        descEl.textContent = adaptForPlayer(targetInfo.desc || '');
        descEl.classList.remove('greyed');
      }
    } else if (!q.huntCompleted) {
      var kills = q.thaotinhKills || 0;
      if (titleEl) titleEl.textContent = 'Săn Thảo Tinh ở Rừng Độc (' + kills + '/5)';
      if (descEl) {
        if (mapData.id === 'mieu_hoang') {
          descEl.textContent = 'Đi qua lối thoát phía đông để sang Rừng Độc Thanh Tụy.';
        } else {
          descEl.textContent = 'Hạ gục 5 Thảo Tinh Nhỏ ở vành ngoài Rừng Độc.';
        }
        descEl.classList.remove('greyed');
      }
    } else if (sectStage === 0) {
      if (titleEl) titleEl.textContent = 'Từ biệt Linh Nhi';
      if (descEl) {
        descEl.textContent = adaptForPlayer('Linh Nhi muốn theo ca ca lên tông môn. Nói chuyện với cô bé trước khi lên đường.');
        descEl.classList.remove('greyed');
      }
    } else if (sectStage === 1) {
      if (titleEl) titleEl.textContent = 'Báo danh ở Lối Vào';
      if (descEl) {
        descEl.textContent = 'Đi đường xuống núi ở phía nam Miếu Hoang để tới sơn môn, gặp Tiếp Dẫn Đệ Tử.';
        descEl.classList.remove('greyed');
      }
    } else if (sectStage === 2) {
      if (titleEl) titleEl.textContent = 'Diện kiến Chưởng Môn';
      if (descEl) {
        descEl.textContent = 'Vào Đại Điện ở giữa trục chính của sơn môn, chưởng môn đang đợi.' +
          (q.starterSwordGranted ? ' Tông môn đã cấp Kiếm Đệ Tử — mở Túi đồ, chọn kiếm rồi bấm Trang bị để cầm kiếm.' : '');
        descEl.classList.remove('greyed');
      }
    } else if (sectStage === 3) {
      if (titleEl) titleEl.textContent = 'Nhận lệnh từ Chấp Sự';
      if (descEl) {
        descEl.textContent = 'Chấp Sự ở Quảng Trường sẽ cấp phòng ở và sổ tay đệ tử.';
        descEl.classList.remove('greyed');
      }
    } else if (targetInfo && targetInfo.title) {
      // Đợt 6: chuỗi nhiệm vụ chính mainStage — panel KHÔNG BAO GIỜ trống hướng
      var prog = mainStageProgressText(targetInfo);
      if (titleEl) titleEl.textContent = targetInfo.title + (prog ? ' (' + prog + ')' : '');
      if (descEl) {
        descEl.textContent = adaptForPlayer(targetInfo.desc || '');
        descEl.classList.remove('greyed');
      }
    } else {
      if (titleEl) titleEl.textContent = 'Khám phá Tông Môn';
      if (descEl) {
        descEl.textContent = 'Đã nhập môn. Tự do tham quan 14 khu của sơn môn, luyện công ở Rừng Trúc và Khu Huấn Luyện.';
        descEl.classList.add('greyed');
      }
    }

    if (distEl) {
      if (sectStage >= 4 && targetInfo && targetInfo.mapId) {
        if (targetInfo.mapId === mapData.id) {
          var destM = (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.resolveQuestDestination) ? window.GameEngine.resolveQuestDestination(targetInfo) : null;
          if (destM) {
            var stepDistM = Math.round(Math.hypot(player.x - destM.x, player.y - destM.y) / 24);
            distEl.textContent = 'Khoảng cách: ~' + stepDistM + ' bước';
          } else {
            distEl.textContent = 'Trong khu vực';
          }
        } else {
          distEl.textContent = 'Đích ở ' + (mapNames[targetInfo.mapId] || targetInfo.mapId);
        }
      } else if (sectStage >= 4) {
        distEl.textContent = 'Tự do rèn luyện';
      } else if (targetInfo) {
        if (targetInfo.mapId === mapData.id) {
          var dest = (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.resolveQuestDestination) ? window.GameEngine.resolveQuestDestination(targetInfo) : null;
          if (dest) {
            var stepDist = Math.round(Math.hypot(player.x - dest.x, player.y - dest.y) / 24);
            distEl.textContent = 'Khoảng cách: ~' + stepDist + ' bước';
          } else if (targetInfo.kind === 'hunt') {
            distEl.textContent = 'Bãi quái vành ngoài';
          } else {
            distEl.textContent = 'Trong khu vực';
          }
        } else {
          distEl.textContent = 'Đích ở ' + (mapNames[targetInfo.mapId] || targetInfo.mapId);
        }
      } else {
        distEl.textContent = 'Tự do rèn luyện';
      }
    }

    // Đợt E4: Hiển thị danh sách các nhiệm vụ đang theo dõi (tối đa 5)
    var qAPI = (typeof window !== 'undefined' && window.GameQuests) ? window.GameQuests : null;
    if (qAPI && player && player.questState) {
      var trackedList = qAPI.getTrackedQuests(player);
      var trackedContainer = document.getElementById('quest-tracked-list');
      if (!trackedContainer) {
        var body = document.querySelector('#quest-panel .quest-body');
        if (body) {
          trackedContainer = document.createElement('div');
          trackedContainer.id = 'quest-tracked-list';
          trackedContainer.style.marginTop = '6px';
          trackedContainer.style.borderTop = '1px dashed #66522c';
          trackedContainer.style.paddingTop = '4px';
          body.appendChild(trackedContainer);
        }
      }
      if (trackedContainer) {
        if (trackedList.length > 1) {
          trackedContainer.innerHTML = '';
          for (var tIdx = 0; tIdx < trackedList.length; tIdx++) {
            (function (tItem) {
              var tDiv = document.createElement('div');
              tDiv.style.fontSize = '11px';
              tDiv.style.cursor = 'pointer';
              tDiv.style.padding = '2px 0';
              tDiv.style.color = tItem.isPinned ? '#ffd700' : '#aaa';
              tDiv.textContent = (tItem.isPinned ? '📌 ' : '▫ ') + tItem.def.title;
              tDiv.title = 'Bấm để ghim dẫn đường';
              tDiv.addEventListener('click', function (e) {
                e.stopPropagation();
                qAPI.setPinned(player, tItem.def.id);
                updateQuestPanel();
              });
              trackedContainer.appendChild(tDiv);
            })(trackedList[tIdx]);
          }
          trackedContainer.classList.remove('hidden');
        } else {
          trackedContainer.innerHTML = '';
        }
      }
    }
  }

  /**
   * Cập nhật bản đồ nhỏ (Minimap)
   */
  function updateMinimap(monsters) {
    if (!minimapCtx || !minimapCanvas || !player || !mapData) return;

    var mw = minimapCanvas.width;
    var mh = minimapCanvas.height;

    // Đợt RETINA: hệ số backing/CSS của bản đồ nhỏ (2 khi DPR ≥ 2, 1 khi
    // DPR 1), lấy từ biến lưu lúc init. Mọi bán kính chấm/viền cố định
    // nhân hệ số này để giữ đúng cỡ hiển thị CSS như trước khi tăng backing.
    var mmK = minimapScaleK || 1;

    minimapCtx.clearRect(0, 0, mw, mh);

    updateMinimapBackground();

    if (minimapBgImg && minimapBgImg.complete && minimapBgImg.naturalWidth > 0) {
      if (mapData.expand) {
        // MAPEXPAND: tranh lõi đúng tỉ lệ góc tây-bắc, vành tô màu chủ đề.
        var exMM = mapData.expand;
        minimapCtx.fillStyle = exMM.palette.base2;
        minimapCtx.fillRect(0, 0, mw, mh);
        if (exMM.theme === 'soncoc') {
          minimapCtx.fillStyle = exMM.palette.base;
          minimapCtx.fillRect(0, 0, exMM.coreW / mapData.width * mw, exMM.coreH / mapData.height * mh);
          minimapCtx.drawImage(minimapBgImg, 384 / mapData.width * mw, 256 / mapData.height * mh, 1152 / mapData.width * mw, 768 / mapData.height * mh);
        } else {
          minimapCtx.drawImage(minimapBgImg, 0, 0, exMM.coreW / mapData.width * mw, exMM.coreH / mapData.height * mh);
        }
      } else {
        minimapCtx.drawImage(minimapBgImg, 0, 0, mw, mh);
      }
    } else if (mapData.id === 'vinh-ngu-dinh') {
      // VINHNGUDINH: minimap thủ tục — nước vịnh, bờ bắc, cầu + sàn đình.
      minimapCtx.fillStyle = '#3d84a0'; minimapCtx.fillRect(0, 0, mw, mh);
      minimapCtx.fillStyle = '#7da364';
      minimapCtx.beginPath(); minimapCtx.moveTo(0, 0); minimapCtx.lineTo(mw, 0);
      for (var mmx = mw; mmx >= 0; mmx -= 6) {
        var mwx = mmx / mw * 1920;
        minimapCtx.lineTo(mmx, (600 + 110 * Math.sin(mwx / 380 + 0.6)) / 1280 * mh);
      }
      minimapCtx.closePath(); minimapCtx.fill();
      minimapCtx.fillStyle = '#9a7648';
      [[404,610,84,372],[922,600,80,260],[1432,630,76,352],[776,848,364,288]].forEach(function (pr) {
        minimapCtx.fillRect(pr[0] / 1920 * mw, pr[1] / 1280 * mh, pr[2] / 1920 * mw, pr[3] / 1280 * mh);
      });
    } else {
      minimapCtx.fillStyle = '#222822';
      minimapCtx.fillRect(0, 0, mw, mh);
    }

    var scaleX = mw / mapData.width;
    var scaleY = mh / mapData.height;

    // Chấm Linh Nhi (khi ở Miếu Hoang)
    if (mapData.id === 'mieu_hoang' && mapData.linhnhi) {
      var lnx = mapData.linhnhi.feetX * scaleX;
      var lny = mapData.linhnhi.feetY * scaleY;

      minimapCtx.save();
      minimapCtx.shadowColor = '#b870ff';
      minimapCtx.shadowBlur = 6 * mmK;
      minimapCtx.fillStyle = '#b870ff';
      minimapCtx.beginPath();
      minimapCtx.arc(lnx, lny, 3.5 * mmK, 0, Math.PI * 2);
      minimapCtx.fill();
      minimapCtx.restore();
    }

    // Chấm quái vật (khi ở Rừng Độc)
    if (mapData.id === 'rung-doc' && monsters && monsters.length > 0) {
      for (var i = 0; i < monsters.length; i++) {
        var m = monsters[i];
        if (m.state === 'dead') continue;
        var mx = m.x * scaleX;
        var my = m.y * scaleY;

        minimapCtx.save();
        if (m.isElite) {
          minimapCtx.shadowColor = '#ffe9a8';
          minimapCtx.shadowBlur = 8 * mmK;
          minimapCtx.fillStyle = '#ffe9a8';
          minimapCtx.beginPath();
          minimapCtx.arc(mx, my, 4.5 * mmK, 0, Math.PI * 2);
          minimapCtx.fill();
        } else {
          minimapCtx.fillStyle = '#e85555';
          minimapCtx.beginPath();
          minimapCtx.arc(mx, my, 2.2 * mmK, 0, Math.PI * 2);
          minimapCtx.fill();
        }
        minimapCtx.restore();
      }
    }

    // Đợt 6 (mục 15, hồ sơ 10D): chấm vàng tại đích nhiệm vụ khi cùng bản đồ
    var mmSet = stateAPI ? stateAPI.loadSettings() : null;
    if (!mmSet || mmSet.minimapDestDot !== false) {
      try {
        var engMM = (typeof window !== 'undefined' && window.GameEngine) ? window.GameEngine : null;
        var tInfoMM = (engMM && engMM.getQuestTargetInfo) ? engMM.getQuestTargetInfo() : null;
        var destMM = (tInfoMM && engMM.resolveQuestDestination) ? engMM.resolveQuestDestination(tInfoMM) : null;
        // Đợt P2B: điểm tử — chấm xanh rỗng (khác chấm vàng nhiệm vụ), chỉ cùng map.
        var p2bMM = (typeof window !== 'undefined') ? window.GameP2B : null;
        var dpMM = (p2bMM && p2bMM.getDeathPoint && player) ? p2bMM.getDeathPoint(player) : null;
        if (dpMM && dpMM.mapId === mapData.id) {
          var dpx = dpMM.x * scaleX;
          var dpy = dpMM.y * scaleY;
          minimapCtx.save();
          minimapCtx.strokeStyle = '#8fd8ff';
          minimapCtx.lineWidth = 1.6 * mmK;
          minimapCtx.beginPath();
          minimapCtx.arc(dpx, dpy, 4.6 * mmK, 0, Math.PI * 2);
          minimapCtx.stroke();
          minimapCtx.fillStyle = '#8fd8ff';
          minimapCtx.beginPath();
          minimapCtx.arc(dpx, dpy, 1.5 * mmK, 0, Math.PI * 2);
          minimapCtx.fill();
          minimapCtx.restore();
        }

        if (destMM && (!destMM.mapId || destMM.mapId === mapData.id)) {
          var dxMM = destMM.x * scaleX;
          var dyMM = destMM.y * scaleY;
          minimapCtx.save();
          minimapCtx.shadowColor = '#ffd94d';
          minimapCtx.shadowBlur = 7 * mmK;
          minimapCtx.fillStyle = '#ffd94d';
          minimapCtx.beginPath();
          minimapCtx.arc(dxMM, dyMM, 3.4 * mmK, 0, Math.PI * 2);
          minimapCtx.fill();
          minimapCtx.restore();
        }
      } catch (e) { /* bản đồ nhỏ vẫn vẽ bình thường nếu đích không xác định được */ }
    }

    // Chấm người chơi Hà Nhân (trắng sáng)
    var px = player.x * scaleX;
    var py = player.y * scaleY;

    minimapCtx.save();
    minimapCtx.shadowColor = '#ffffff';
    minimapCtx.shadowBlur = 5 * mmK;
    minimapCtx.fillStyle = '#ffffff';
    minimapCtx.strokeStyle = '#222222';
    minimapCtx.lineWidth = 1 * mmK;
    minimapCtx.beginPath();
    minimapCtx.arc(px, py, 3.8 * mmK, 0, Math.PI * 2);
    minimapCtx.fill();
    minimapCtx.stroke();
    minimapCtx.restore();
  }

  /**
   * Cập nhật định kỳ từ Engine (mỗi khung hình)
   */
  function update(playerObj, mapObj, extraData) {
    player = playerObj;
    mapData = mapObj;
    var extras = extraData || {};

    refreshHUD();
    updateMinimap(extras.monsters);

    // Cập nhật Chuỗi Săn chip
    var chainChip = document.getElementById('hud-hunt-chain');
    var chainCountEl = document.getElementById('chain-count');
    var chainBonusEl = document.getElementById('chain-bonus');
    if (chainChip && player.huntChain) {
      if (mapData.id === 'rung-doc' && player.huntChain.count > 0) {
        chainChip.classList.remove('hidden');
        if (chainCountEl) chainCountEl.textContent = player.huntChain.count;
        var bonus = stateAPI ? stateAPI.calcChainBonus(player.huntChain.count) : 0;
        if (chainBonusEl) chainBonusEl.textContent = '(+' + bonus + '% rơi đồ)';
      } else {
        chainChip.classList.add('hidden');
      }
    }

    // Cập nhật Cooldown kỹ năng trên thanh skill (theo registry, Đợt K1):
    // tổng hồi chiêu lấy từ định nghĩa chiêu, phần còn lại từ engine.
    if (extras.skillsCd && window.GameSkills) {
      var loadoutCd = window.GameSkills.getLoadout(player);
      for (var si = 0; si < loadoutCd.length; si++) {
        // Đợt SKILL-EQUIP-UI: ô trống (null) không có hồi chiêu để cập nhật.
        if (!loadoutCd[si]) continue;
        updateSkillSlotUI(si + 1, extras.skillsCd[loadoutCd[si].id] || 0, loadoutCd[si].cooldown);
      }
    }

    // Làm mới thanh pháp quyết canh tác mỗi giây khi ở map ruộng để đếm
    // ngược hồi chiêu chạy và nút mở lại khi hết hồi chiêu (trước đây thanh
    // chỉ vẽ lại khi đổi map/bấm cast nên đếm ngược đóng băng, nút khóa cứng).
    // PLOTFIELD: làm mới cả khi thanh đang hiện ở chế độ Linh Điền (đứng gần
    // ruộng Miếu Hoang); updateFarmSkillBar(true) giữ nguyên chế độ hiện tại.
    if ((mapData && mapData.id === 'ruong-linh-me') || (farmSkillBarVisible && farmSkillBarMode === 'linhdien')) {
      var nowMs = Date.now();
      if (nowMs - lastFarmBarRefresh >= 1000) {
        lastFarmBarRefresh = nowMs;
        updateFarmSkillBar(true);
      }
    }

    // Đợt DANSKILL-MAP: lưới an toàn cho thanh luyện đan — nếu đang ở map
    // Đan Phòng mà thanh chưa hiện (load thẳng vào map từ save, hoặc một
    // đường đổi map không qua switchMap), hiện thanh lên; đếm ngược chạy
    // bằng timer 500ms riêng của thanh, không cần làm mới ở đây.
    if (mapData && mapData.id === 'phong-luyen-dan' && !danskillBarVisible) {
      updateDanskillBar(true);
    }
  }

  /**
   * Dựng các ô nút kỹ năng từ registry (Đợt K1): mỗi ô trên thanh lấy
   * chiêu theo LOADOUT của js/skills.js — tooltip gồm tên + hệ + hao phí,
   * icon theo def.icon, nhãn theo def.shortName, bấm để castSkill(id).
   */
  // Đợt ƯU TIÊN: hậu tố tên đường tu cho nhãn cảnh giới (HUD + Bảng Nhân
  // Vật). Viền áo nhuộm theo đường tu chưa làm đợt này — thay bằng chấm
  // màu đường cạnh tên đường (xem js/duong-tu.js).
  function cultivationPathSuffix() {
    if (!player || !player.cultivationPath) return '';
    var dt = (typeof window !== 'undefined') ? window.GameDuongTu : null;
    var name = (dt && dt.pathName) ? dt.pathName(player.cultivationPath) : player.cultivationPath;
    var dual = '';
    if (player.dualPath) {
      var dName = (dt && dt.pathName) ? dt.pathName(player.dualPath) : player.dualPath;
      dual = ' + kiêm tu ' + dName;
    }
    return ' · ' + name + dual;
  }

  function bindSkillSlots() {
    if (!window.GameSkills) return;
    // Đợt ƯU TIÊN: đội hình 8 ô đổi theo đường tu đã chọn.
    // Đợt SKILL-EQUIP-UI: đội hình có thể có ô trống (null) — giữ đúng vị
    // trí ô 1–8, ô trống vẽ mờ + nhãn "Trống", bấm báo mở Trang Bị Skill.
    var loadout = window.GameSkills.getLoadout(player);
    for (var i = 0; i < 8; i++) {
      (function (def, idx) {
        var slot = document.getElementById('skill-slot-' + (idx + 1));
        if (!slot) return;
        if (slot._skillClickHandler) slot.removeEventListener('click', slot._skillClickHandler);
        slot._skillClickHandler = null;
        var icon = slot.querySelector('.skill-icon');
        var tag = slot.querySelector('.skill-name-tag');
        var hk = slot.querySelector('.skill-hotkey');
        if (hk) hk.textContent = String(idx + 1);
        if (!def) {
          slot.classList.add('skill-slot-empty');
          slot.title = '[' + (idx + 1) + '] Ô trống — mở Trang Bị Skill trong Sổ Chiêu để gắn chiêu';
          slot.setAttribute('aria-label', 'Ô trống ' + (idx + 1));
          if (icon) icon.className = 'skill-icon';
          if (tag) tag.textContent = 'Trống';
          updateSkillSlotUI(idx + 1, 0, 0);
          slot._skillClickHandler = function () {
            if (window.GameUI && window.GameUI.showToast) {
              window.GameUI.showToast('Ô ' + (idx + 1) + ' đang trống — mở Bảng Nhân Vật → Sổ Chiêu → Trang Bị Skill để gắn chiêu.');
            }
          };
          slot.addEventListener('click', slot._skillClickHandler);
          return;
        }
        slot.classList.remove('skill-slot-empty');
        var lang = window.GameSkills.elementLang(window.GameSkills.elementOf(def));
        var title = '[' + (idx + 1) + '] ' + def.name + ' (' + lang.name + ')';
        if (def.cost && def.cost.amount > 0) title += ' - Tốn ' + def.cost.amount + ' Linh lực';
        if (def.desc) title += ' — ' + def.desc;
        slot.title = title;
        slot.setAttribute('aria-label', def.name);
        if (icon) icon.className = 'skill-icon ' + def.icon;
        if (tag) tag.textContent = def.shortName || def.name;
        // Đợt ƯU TIÊN: dựng lại thanh kỹ năng khi đổi đường tu — gỡ
        // listener cũ trước khi gắn mới để không tung chiêu 2 lần.
        slot._skillClickHandler = function () {
          if (window.GameEngine && window.GameEngine.castSkill) {
            window.GameEngine.castSkill(def.id);
          }
        };
        slot.addEventListener('click', slot._skillClickHandler);
      })(loadout[i], i);
    }
  }

  // Đợt ƯU TIÊN: dựng lại thanh kỹ năng sau khi chọn/đổi/kiêm tu đường
  // (GameDuongTu gọi sau khi ghi đường mới).
  function refreshSkillSlots() {
    bindSkillSlots();
  }

  function updateSkillSlotUI(slotNum, remainingCd, totalCd) {
    var slot = document.getElementById('skill-slot-' + slotNum);
    if (!slot) return;
    var overlay = slot.querySelector('.skill-cd-overlay');
    var cdText = slot.querySelector('.skill-cd-text');

    if (remainingCd > 0) {
      var ratio = remainingCd / totalCd;
      if (overlay) overlay.style.transform = 'scaleY(' + ratio + ')';
      if (cdText) cdText.textContent = remainingCd.toFixed(1) + 's';
    } else {
      if (overlay) overlay.style.transform = 'scaleY(0)';
      if (cdText) cdText.textContent = '';
    }
  }

  function triggerSkillShake(slotNum) {
    var slot = document.getElementById('skill-slot-' + slotNum);
    if (!slot) return;
    slot.classList.remove('shake');
    // void reflow to restart animation
    void slot.offsetWidth;
    slot.classList.add('shake');
  }

  /**
   * Mở hộp thoại với NPC
   */
  function openDialogue(npc) {
    if (!npc || !npc.dialogue || npc.dialogue.length === 0) return;

    // Đợt P2G: chèn thoại riêng theo mốc hảo cảm (chữ do đội viết, chờ Bui duyệt).
    // Không sửa npc.dialogue: caller có thể truyền chính object NPC của mapdata.
    var p2gLines = npc.dialogue;
    if (typeof window !== 'undefined' && window.GameP2G && window.GameP2G.hasNpc && window.GameP2G.hasNpc(npc.id)) {
      try {
        var p2gExtra = window.GameP2G.extraDialogueFor(npc.id, player);
        if (p2gExtra && p2gExtra.length) p2gLines = npc.dialogue.concat(p2gExtra);
      } catch (e) {}
    }

    dialogueState.active = true;
    dialogueState.npc = npc;
    dialogueState.step = 0;
    dialogueState.lines = p2gLines;
    dialogueState.choiceShown = false;
    dialogueState.prevStepId = null;
    if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.getQuestTargetInfo) {
      var curInfo = window.GameEngine.getQuestTargetInfo();
      dialogueState.prevStepId = curInfo ? curInfo.stepId : null;
    }
    var choicesEl = document.getElementById('dialogue-choices');
    if (choicesEl) { choicesEl.innerHTML = ''; choicesEl.classList.add('hidden'); }

    var dialogueBox = document.getElementById('dialogue-box');
    var nameEl = document.getElementById('dialogue-npc-name');
    var portraitEl = document.getElementById('dialogue-portrait');

    if (nameEl) nameEl.textContent = npc.name;
    if (portraitEl) {
      // Chân dung riêng (2026-11-20, sửa hình Linh Nhi): NPC có npc.portrait thì
      // dùng ảnh chân dung cắt sẵn vừa đúng khung 68x80 (miệng + tóc đầy đủ),
      // không qua khung nền 311px (khung đó cắt mất miệng Linh Nhi). Probe chốt
      // tỉ lệ chỉ áp dụng cho ảnh asset thường.
      if (npc.portrait) {
        portraitEl.style.backgroundImage = 'url(' + npc.portrait + ')';
        portraitEl.style.backgroundSize = '68px 80px';
        portraitEl.style.backgroundPosition = '0px 0px';
        portraitEl.setAttribute('data-portrait-asset', npc.portrait);
      } else {
      portraitEl.style.backgroundImage = 'url(' + npc.asset + ')';
      // Giữ đúng tỉ lệ gốc của từng NPC (hotfix 2026-11-09): trước đây mọi NPC bị
      // ép vào khung nền 140x311 chỉnh tay cho Linh Nhi (252x560) — NPC khác bị
      // bóp ngang tới 34% và cắt lệch mặt. Nay tính bề rộng nền theo tỉ lệ thật
      // của tệp (originalW/originalH), giữ nguyên chiều cao hiển thị 311px và
      // căn giữa khuôn mặt; với Linh Nhi kết quả trùng hệt thông số cũ (140px, -36px).
      var portraitH = 311;
      var natW = npc.originalW || 252;
      var natH = npc.originalH || 560;
      var portraitW = Math.max(68, Math.round(portraitH * natW / natH));
      portraitEl.style.backgroundSize = portraitW + 'px ' + portraitH + 'px';
      portraitEl.style.backgroundPosition = Math.round(-(portraitW - 68) / 2) + 'px -12px';
      // NPCFIX 2026-11-09: chốt lại bề rộng theo bitmap THẬT khi ảnh nạp xong.
      // Cùng gốc lỗi "vỡ hình" ngoài thế giới: cache Pages còn giữ ảnh cũ khác khổ
      // với dữ liệu mới thì tỉ lệ tính từ originalW/originalH vẫn bóp chân dung.
      portraitEl.setAttribute('data-portrait-asset', npc.asset);
      (function (el, asset, ph) {
        var probe = new Image();
        probe.onload = function () {
          if (el.getAttribute('data-portrait-asset') !== asset) return;
          if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
            var pw = Math.max(68, Math.round(ph * probe.naturalWidth / probe.naturalHeight));
            el.style.backgroundSize = pw + 'px ' + ph + 'px';
            el.style.backgroundPosition = Math.round(-(pw - 68) / 2) + 'px -12px';
          }
        };
        probe.src = asset;
      })(portraitEl, npc.asset, portraitH);
      } // else: NPC không có chân dung riêng -> khung nền 311px như cũ
    }

    if (dialogueBox) dialogueBox.classList.remove('hidden');
    // Đợt UIKIT-INTEGRATE (quyết định 3): điện thoại ẩn thanh skill khi thoại;
    // CSS chỉ ẩn ở biến thể phone, PC giữ cả hai. Gỡ ở closeDialogue.
    if (typeof document !== 'undefined' && document.body) document.body.classList.add('uikit-dialogue-open');
    renderDialogueLine();
  }

  function renderDialogueLine() {
    var textEl = document.getElementById('dialogue-text');
    // Đợt AVATAR-TY: nhân vật nữ thì thoại gọi "tỷ tỷ" thay "ca ca".
    // Giọng lồng tiếng tra theo đúng chữ hiển thị: câu đã đổi xưng hô
    // chưa có audio tỷ tỷ nên im lặng, không đọc sai "ca ca".
    var line = adaptForPlayer(dialogueState.lines[dialogueState.step]);
    if (textEl && line) {
      textEl.textContent = line;
    }
    // Lồng tiếng (Đợt 3, Note 3A): phát audio của đúng câu đang hiển thị
    if (typeof window !== 'undefined' && window.GameVoice && line) {
      window.GameVoice.playFor(dialogueState.npc ? dialogueState.npc.name : '', line);
    }
  }

  function advanceDialogue() {
    if (!dialogueState.active) return;
    if (audioAPI) audioAPI.playClick();

    dialogueState.step++;
    if (dialogueState.step < dialogueState.lines.length) {
      renderDialogueLine();
    } else if (dialogueState.npc && dialogueState.npc.id === 'npc_chapsu' && !dialogueState.choiceShown) {
      showChapsuChoices();
    } else if (dialogueState.npc && dialogueState.npc.id === 'npc_tuan_thu_su' && !dialogueState.choiceShown) {
      showTuanThuSuChoices();
    } else if (dialogueState.npc && dialogueState.npc.id === 'npc_truonglao_duocdien' && !dialogueState.choiceShown) {
      showTruongLaoChoices();
    } else if (dialogueState.npc && dialogueState.npc.id === 'npc_duocsu' && !dialogueState.choiceShown) {
      showDuocSuChoices();
    } else if (dialogueState.npc && typeof window !== 'undefined' && window.GameP2G &&
               window.GameP2G.hasNpc && window.GameP2G.hasNpc(dialogueState.npc.id) &&
               !dialogueState.choiceShown) {
      // Đợt P2G: NPC trọng điểm chưa có menu riêng -> menu hảo cảm.
      showAffectionChoices(dialogueState.npc.id);
    } else {
      closeDialogue();
    }
  }

  // Đợt ELDER (Bui 01:32 & 01:37): Menu lựa chọn của Trưởng Lão Dược Điền
  var elderDemoTimer = null;
  function showTruongLaoChoices() {
    dialogueState.choiceShown = true;
    var box = document.getElementById('dialogue-choices');
    if (!box) { closeDialogue(); return; }
    box.innerHTML = '';
    box.classList.remove('hidden');

    var mkBtn = function (label, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn wood dialogue-choice-btn';
      b.textContent = label;
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        fn();
      });
      box.appendChild(b);
    };

    var q = (player && player.quests) || {};
    var sectDone = (q.sectStage || 0) >= 4;
    var ld = (typeof window !== 'undefined' && window.GameLinhDien) ? window.GameLinhDien : null;

    if (!sectDone) {
      var textEl = document.getElementById('dialogue-text');
      if (textEl) {
        textEl.textContent = 'Trưởng Lão Dược Điền: Ruộng Linh Mễ này là căn cơ nông nghiệp của Thanh Vân Tông ta. Ngươi chưa chính thức nhập môn, chớ nên nóng vội.';
        if (typeof window !== 'undefined' && window.GameVoice && window.GameVoice.playFor) window.GameVoice.playFor('Trưởng Lão Dược Điền', 'Ruộng Linh Mễ này là căn cơ nông nghiệp của Thanh Vân Tông ta. Ngươi chưa chính thức nhập môn, chớ nên nóng vội.');
      }
      mkBtn('Rời đi', function () { closeDialogue(); });
      return;
    }

    var allLearned = ld && ld.isSpellLearned &&
                     ld.isSpellLearned(player, 'linh-vu') &&
                     ld.isSpellLearned(player, 'tru-ue') &&
                     ld.isSpellLearned(player, 'thoi-sinh') &&
                     ld.isSpellLearned(player, 'dan-linh');

    if (!allLearned) {
      mkBtn('Xem Trưởng Lão thị phạm 4 Pháp Quyết', function () {
        startElderDemoUI();
      });
      mkBtn('Bái lĩnh truyền thừa 4 Pháp Quyết ngay', function () {
        learnAllSpellsFromElderUI();
      });
    } else {
      mkBtn('Mở Linh Điền (Ruộng Dược)', function () {
        closeDialogue();
        if (ld && ld.openPanel) ld.openPanel();
      });
      mkBtn('Xem lại thị phạm các cấp độ', function () {
        startElderDemoUI();
      });
    }
    // PLOTFIELD: đường nhanh tới ruộng Linh Điền từ thoại Trưởng Lão (người dạy ruộng).
    mkBtn('Dẫn đường tới Linh Điền', function () {
      closeDialogue();
      var eng = (typeof window !== 'undefined') ? window.GameEngine : null;
      var center = (ld && ld.FIELD_CENTER) ? ld.FIELD_CENTER : { x: 1395, y: 1020 };
      if (eng && eng.startAutoPathTo) {
        eng.startAutoPathTo('mieu_hoang', center.x, center.y, 90, 'Linh Điền');
      }
    });
    mkBtn('Rời đi', function () { closeDialogue(); });
  }

  function startElderDemoUI() {
    var ld = (typeof window !== 'undefined' && window.GameLinhDien) ? window.GameLinhDien : null;
    if (!ld || !ld.ELDER_DEMO_STEPS) {
      learnAllSpellsFromElderUI();
      return;
    }

    var steps = ld.ELDER_DEMO_STEPS;
    var currentStep = 0;
    var textEl = document.getElementById('dialogue-text');
    var box = document.getElementById('dialogue-choices');
    if (box) {
      box.innerHTML = '';
      box.classList.remove('hidden');
      var skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'btn wood dialogue-choice-btn';
      skipBtn.textContent = 'Bỏ qua trình diễn (Skip)';
      skipBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (elderDemoTimer) clearTimeout(elderDemoTimer);
        ld.simulateElderDemo(player, true);
        if (textEl) {
          textEl.textContent = 'Trưởng Lão Dược Điền: Ngươi quả là kỳ tài thông tuệ, vừa nhìn đã thấu suốt bí quyết!';
          if (typeof window !== 'undefined' && window.GameVoice && window.GameVoice.playFor) window.GameVoice.playFor('Trưởng Lão Dược Điền', 'Ngươi quả là kỳ tài thông tuệ, vừa nhìn đã thấu suốt bí quyết!');
        }
        showTruongLaoChoices();
      });
      box.appendChild(skipBtn);
    }

    function runStep() {
      if (currentStep >= steps.length) {
        if (player.quests && player.quests.elderQuest) {
          player.quests.elderQuest.demoDone = true;
          player.quests.elderQuest.stage = 2;
        }
        if (stateAPI) stateAPI.savePlayer(player);
        if (textEl) {
          textEl.textContent = 'Trưởng Lão Dược Điền: Đó là 4 đại pháp quyết linh điền của tông môn ở các cấp độ. Ngươi đã sẵn sàng tiếp nhận truyền thừa chưa?';
          if (typeof window !== 'undefined' && window.GameVoice && window.GameVoice.playFor) window.GameVoice.playFor('Trưởng Lão Dược Điền', 'Đó là 4 đại pháp quyết linh điền của tông môn ở các cấp độ. Ngươi đã sẵn sàng tiếp nhận truyền thừa chưa?');
        }
        showTruongLaoChoices();
        return;
      }

      var res = ld.executeElderDemoStep(player, currentStep);
      var s = steps[currentStep];
      if (textEl) {
        textEl.textContent = 'Trưởng Lão Dược Điền: ' + s.desc;
      }
      if (audioAPI && audioAPI.playChime) audioAPI.playChime();

      var spText = '[' + s.name + ' - ' + s.rankName + ']';
      if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.spawnFloatingText) {
        var fxX = (res && typeof res.x === 'number') ? res.x : 225;
        var fxY = (res && typeof res.y === 'number') ? res.y - 20 : 400;
        window.GameEngine.spawnFloatingText(spText, fxX, fxY, s.color);
      }

      currentStep++;
      elderDemoTimer = setTimeout(runStep, 1200); // 1.2s mỗi bậc (PROVISIONAL)
    }

    runStep();
  }

  function learnAllSpellsFromElderUI() {
    if (elderDemoTimer) clearTimeout(elderDemoTimer);
    var ld = (typeof window !== 'undefined' && window.GameLinhDien) ? window.GameLinhDien : null;
    if (ld && ld.learnAllSpellsFromElder) {
      var r = ld.learnAllSpellsFromElder(player);
      if (audioAPI && audioAPI.playChime) audioAPI.playChime();
      showToast(r.msg || 'Đã lĩnh hội 4 Pháp Quyết Linh Điền!');
      refreshHUD();
    }
    closeDialogue();
  }

  // Đợt 6: lựa chọn dịch vụ của Chấp Sự hiện ở cuối thoại (đổi đan / luyện Trúc Cơ Đan)
  function showChapsuChoices() {
    dialogueState.choiceShown = true;
    var box = document.getElementById('dialogue-choices');
    if (!box) { closeDialogue(); return; }
    box.innerHTML = '';
    box.classList.remove('hidden');
    var mkBtn = function (label, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn wood dialogue-choice-btn';
      b.textContent = label;
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        fn();
      });
      box.appendChild(b);
    };
    mkBtn('Đổi Tu Luyện Đan (15 LT/viên)', function () {
      closeDialogue();
      openPillExchangeModal();
    });
    mkBtn('Luyện Trúc Cơ Đan', function () {
      if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.refineTrucCoDan) {
        window.GameEngine.refineTrucCoDan();
      }
      closeDialogue();
    });
    // Đợt T1: Đột Phá Tiểu Mốc — bảng điều kiện trần mốc (đầy 5 đường + Linh
    // Thạch + nguyên liệu vùng), mở tại Chấp Sự Đường bất cứ lúc nào.
    mkBtn('Đột Phá Tiểu Mốc', function () {
      closeDialogue();
      if (typeof window !== 'undefined' && window.GameTieuMoc && window.GameTieuMoc.openPanel) {
        window.GameTieuMoc.openPanel();
      }
    });
    // Đợt T2: Đột Phá Trúc Cơ — bảng đột phá đại cảnh giới (đủ/thiếu từng
    // điều kiện + nút Chỉ đường + độ kiếp diễn thật), mở tại Chấp Sự.
    mkBtn('Đột Phá Trúc Cơ (Độ Kiếp)', function () {
      closeDialogue();
      if (typeof window !== 'undefined' && window.GameDotPha && window.GameDotPha.openPanel) {
        window.GameDotPha.openPanel();
      }
    });
    // Đợt DANPHONG: Bảng Nhiệm Vụ Thu Thập + trả nhiệm vụ ngay tại Chấp Sự
    var dp = (typeof window !== 'undefined' && window.GameDanPhong) ? window.GameDanPhong : null;
    if (dp && player && player.quests && (player.quests.sectStage || 0) >= 4) {
      var activeDef = dp.activeQuest ? dp.activeQuest(player) : null;
      if (activeDef) {
        var prog = dp.questProgress(player, activeDef);
        if (prog && prog.ready) {
          mkBtn('Trả Nhiệm Vụ Thu Thập (đã đủ ' + prog.need + ' vật phẩm)', function () {
            var res = dp.turnInQuest(player);
            if (res && res.msg) showToast(res.msg);
            refreshHUD();
            closeDialogue();
          });
        }
      }
      mkBtn('Bảng Nhiệm Vụ Thu Thập', function () {
        closeDialogue();
        if (dp.openPanel) dp.openPanel('board');
      });
      mkBtn('Vào Đan Phòng (Luyện Đan)', function () {
        closeDialogue();
        if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.switchMap) {
          window.GameEngine.switchMap('phong-luyen-dan', { x: 800, y: 700 });
        } else if (dp.openPanel) {
          dp.openPanel('refine');
        }
      });
    }
    // Đợt LINHME: Việc vụ Tông Môn (Linh Mễ) tại Chấp Sự
    mkBtn('Việc Vụ Tông Môn (Linh Mễ)', function () {
      closeDialogue();
      openSectQuestModal();
    });

    // Đợt E4: Bảng Treo Thưởng Tông Môn & Tiệm Cống Hiến (Hồ sơ 02§3.1, 22)
    if (player && player.quests && (player.quests.sectStage || 0) >= 4) {
      mkBtn('Bảng Treo Thưởng Tông Môn', function () {
        closeDialogue();
        openBountyBoardModal('board_sect');
      });
      mkBtn('Tiệm Cống Hiến & Đổi Nguyên Tán', function () {
        closeDialogue();
        openSectShopModal();
      });
    }
    // Đợt LINHME: Việc vụ Tông Môn (Linh Mễ) tại Chấp Sự
    mkBtn('Việc Vụ Tông Môn (Linh Mễ)', function () {
      closeDialogue();
      openSectQuestModal();
    });
    // Đợt P2G: mở bảng hảo cảm / tặng quà / tuyến ẩn của Chấp Sự.
    if (typeof window !== 'undefined' && window.GameP2G && window.GameP2G.hasNpc && window.GameP2G.hasNpc('npc_chapsu')) {
      mkBtn('Hảo cảm & Tặng Quà', function () {
        closeDialogue();
        window.GameP2G.openModal('npc_chapsu');
      });
    }
    mkBtn('Rời đi', function () { closeDialogue(); });
  }

  // Đợt P2G: menu hảo cảm cho NPC trọng điểm không có menu dịch vụ riêng.
  function showAffectionChoices(npcId) {
    dialogueState.choiceShown = true;
    var box = document.getElementById('dialogue-choices');
    if (!box) { closeDialogue(); return; }
    box.innerHTML = '';
    box.classList.remove('hidden');
    var mkBtn = function (label, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn wood dialogue-choice-btn';
      b.textContent = label;
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        fn();
      });
      box.appendChild(b);
    };
    mkBtn('Hảo cảm & Tặng Quà', function () {
      closeDialogue();
      if (typeof window !== 'undefined' && window.GameP2G && window.GameP2G.openModal) {
        window.GameP2G.openModal(npcId);
      }
    });
    mkBtn('Rời đi', function () { closeDialogue(); });
  }

  // Đợt LINHME: Lựa chọn dịch vụ của Dược Sư (Vườn Linh Mễ, Việc Tông, Đổi Thức Ăn)
  function showDuocSuChoices() {
    dialogueState.choiceShown = true;
    var box = document.getElementById('dialogue-choices');
    if (!box) { closeDialogue(); return; }
    box.innerHTML = '';
    box.classList.remove('hidden');
    var mkBtn = function (label, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn wood dialogue-choice-btn';
      b.textContent = label;
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        fn();
      });
      box.appendChild(b);
    };
    mkBtn('Vườn Linh Mễ Tông Môn (32 Ô Đất)', function () {
      closeDialogue();
      openTongMonFarmModal();
    });
    mkBtn('Xem Pháp Quyết Canh Tác (4 Kỹ Năng)', function () {
      closeDialogue();
      openFarmSpellLearnModal();
    });
    mkBtn('Việc Vụ Tông Môn (Canh Tác Linh Mễ)', function () {
      closeDialogue();
      openSectQuestModal();
    });
    mkBtn('Đổi Linh Thực / Thức Ăn Hồi Phục', function () {
      closeDialogue();
      openFoodExchangeModal();
    });
    mkBtn('Rời đi', function () { closeDialogue(); });
  }

  // Đợt LINHME: Lựa chọn dịch vụ của Dược Sư (Vườn Linh Mễ, Việc Tông, Đổi Thức Ăn)
  function showDuocSuChoices() {
    dialogueState.choiceShown = true;
    var box = document.getElementById('dialogue-choices');
    if (!box) { closeDialogue(); return; }
    box.innerHTML = '';
    box.classList.remove('hidden');
    var mkBtn = function (label, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn wood dialogue-choice-btn';
      b.textContent = label;
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        fn();
      });
      box.appendChild(b);
    };
    mkBtn('Vườn Linh Mễ Tông Môn (32 Ô Đất)', function () {
      closeDialogue();
      openTongMonFarmModal();
    });
    mkBtn('Xem Pháp Quyết Canh Tác (4 Kỹ Năng)', function () {
      closeDialogue();
      openFarmSpellLearnModal();
    });
    mkBtn('Việc Vụ Tông Môn (Canh Tác Linh Mễ)', function () {
      closeDialogue();
      openSectQuestModal();
    });
    mkBtn('Đổi Linh Thực / Thức Ăn Hồi Phục', function () {
      closeDialogue();
      openFoodExchangeModal();
    });
    mkBtn('Rời đi', function () { closeDialogue(); });
  }


  // Đợt N2: menu Tuần Thú Sư theo đúng khung menu NPC của Chấp Sự.
  function showTuanThuSuChoices() {
    dialogueState.choiceShown = true;
    var lt = getLinhThuApi();
    if (lt && player) { var s0 = lt.ensureState(player); s0.metTrainer = true; }
    var box = document.getElementById('dialogue-choices');
    if (!box) { closeDialogue(); return; }
    box.innerHTML = '';
    box.classList.remove('hidden');
    var mkBtn = function (label, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn wood dialogue-choice-btn';
      b.textContent = label;
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        fn();
      });
      box.appendChild(b);
    };
    mkBtn('Xem Linh Thú', function () {
      closeDialogue();
      openLinhThu();
    });
    mkBtn('Xem Chuồng Thú', function () {
      closeDialogue();
      openLinhThu();
    });
    mkBtn('Đổi Đan Thú (2 Linh Chi Rừng + 1 Hoa Giải Độc)', function () {
      doTrainerExchange('dan-thu');
      showTuanThuSuChoices();
    });
    mkBtn('Đổi Yên Linh Thú (2 Đá Nung + 1 Tơ Nhện Xanh)', function () {
      doTrainerExchange('yen-linh-thu');
      showTuanThuSuChoices();
    });
    mkBtn('Đổi Chuông Linh Thú (2 Mảnh Kiếm Gãy + 1 Nguyên Tinh Kim)', function () {
      doTrainerExchange('chuong-linh-thu');
      showTuanThuSuChoices();
    });
    mkBtn('Đổi Giáp Linh Thú (3 Đá Nung + 1 Tim Gỗ Cổ Thụ)', function () {
      doTrainerExchange('giap-linh-thu');
      showTuanThuSuChoices();
    });
    // Quà gặp đầu: đúng một lần theo cờ firstHoanGiven, đọc qua helper
    // của mapdata.js (nguồn sự thật duy nhất qua GameLinhThu).
    var giftAvail = false;
    try {
      var md = (typeof window !== 'undefined') ? (window.GameMapData || window.MapData) : null;
      if (md && md.tuanThuSuFirstGiftAvailable) giftAvail = md.tuanThuSuFirstGiftAvailable(player);
      else if (lt && player) giftAvail = !lt.ensureState(player).firstHoanGiven;
    } catch (e) { giftAvail = false; }
    if (giftAvail) {
      mkBtn('Nhận Linh Thú Hoàn (quà gặp đầu, 1 lần duy nhất)', function () {
        var st = lt.ensureState(player);
        if (st.firstHoanGiven) {
          showToast('Đã nhận quà gặp đầu rồi.');
        } else {
          st.firstHoanGiven = true;
          if (stateAPI) stateAPI.addItemToBag(player, 'linh-thu-hoan', 1);
          if (stateAPI) stateAPI.savePlayer(player);
          showToast('Nhận 1 Linh Thú Hoàn! Đánh quái tới ≤20% máu rồi dùng nút Thuần Phục.');
          refreshHUD();
        }
        showTuanThuSuChoices();
      });
    }
    mkBtn('Rời đi', function () { closeDialogue(); });
  }

  // Đổi đồ ở Tuần Thú Sư theo công thức PROVISIONAL của GameLinhThu.
  function doTrainerExchange(itemId) {
    var lt = getLinhThuApi();
    if (!lt || !player || !stateAPI) return;
    var recipe = lt.EXCHANGE_RECIPES[itemId];
    if (!recipe) return;
    var defs = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS : {};
    for (var i = 0; i < recipe.length; i++) {
      if (stateAPI.countItemInBag(player, recipe[i].id) < recipe[i].count) {
        var d = defs[recipe[i].id];
        showToast('Thiếu nguyên liệu: ' + (d ? d.name : recipe[i].id) + ' ×' + recipe[i].count);
        return;
      }
    }
    for (var j = 0; j < recipe.length; j++) stateAPI.removeItemFromBag(player, recipe[j].id, recipe[j].count);
    stateAPI.addItemToBag(player, itemId, 1);
    stateAPI.savePlayer(player);
    var got = defs[itemId];
    showToast('Đã đổi được ' + (got ? got.name : itemId) + '.');
    refreshHUD();
  }

  function closeDialogue() {
    if (typeof window !== 'undefined' && window.GameVoice) window.GameVoice.stop();
    dialogueState.active = false;
    var dialogueBox = document.getElementById('dialogue-box');
    if (dialogueBox) dialogueBox.classList.add('hidden');
    // Đợt UIKIT-INTEGRATE (quyết định 3): đóng thoại hiện lại thanh skill ngay.
    if (typeof document !== 'undefined' && document.body) document.body.classList.remove('uikit-dialogue-open');
    var choicesEl = document.getElementById('dialogue-choices');
    if (choicesEl) { choicesEl.innerHTML = ''; choicesEl.classList.add('hidden'); }
    var prevStepId = dialogueState.prevStepId;

    if (dialogueState.npc) {
      if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.handleNpcTalked) {
        window.GameEngine.handleNpcTalked(dialogueState.npc.id);
      } else {
        if (dialogueState.npc.id === 'npc_linhnhi') {
          if (!player.quests.talked_linhnhi) {
            player.quests.talked_linhnhi = true;
            player.quests.current = 'hunt';
            player.quests.thaotinhKills = 0;
            player.quests.huntCompleted = false;
            if (stateAPI) stateAPI.savePlayer(player);
            if (audioAPI) audioAPI.playChime();
            showToast('Nhiệm vụ mới: Săn Thảo Tinh ở Rừng Độc');
            refreshHUD();
          }
        }
      }
    }

    // Đợt 6 (mục 17): bước nhiệm vụ vừa thăng bậc trong chuỗi mở đầu -> tự dẫn đường sau 400ms
    if (prevStepId && typeof window !== 'undefined' && window.GameEngine && window.GameEngine.getQuestTargetInfo) {
      var newInfo = window.GameEngine.getQuestTargetInfo();
      var newStepId = newInfo ? newInfo.stepId : null;
      var qq = (player && player.quests) || {};
      if (newStepId && newStepId !== prevStepId && ((qq.sectStage || 0) <= 4)) {
        setTimeout(function () {
          if (!dialogueState.active && window.GameEngine && window.GameEngine.startAutoQuestPath) {
            window.GameEngine.startAutoQuestPath(true);
          }
        }, 400);
      }
    }
    dialogueState.prevStepId = null;
  }

  var toastTimer = null;
  function showToast(message) {
    if (typeof document === 'undefined') return;
    // P2K đợt sửa tab Thông báo: công tắc "Thông báo nhanh trên màn hình" —
    // tắt thì không hiện toast; đọc lỗi thì giữ hành vi live (vẫn hiện).
    try {
      var toastSt = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
      if (toastSt && toastSt.loadSettings && toastSt.loadSettings().showToasts === false) return;
    } catch (e) {}
    var toast = document.getElementById('game-toast');
    if (!toast) return;

    toast.textContent = message;
    toast.classList.remove('hidden');
    // CSS .toast để opacity 0 mặc định và chỉ hiện khi có class 'visible':
    // phải bật 'visible' thì người chơi mới THẤY thông báo (trước đây thiếu
    // dòng này nên mọi toast đều chạy ngầm mà không hiện — kể cả đổi quà).
    toast.classList.add('visible');

    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('visible');
      toast.classList.add('hidden');
    }, 2800);
  }

  var zoneTitleTimer = null;
  function showZoneTitle(name, desc) {
    // P2K đợt sửa tab Thông báo: công tắc "Bảng tên vùng khi vào vùng mới" —
    // tắt thì không hiện bảng tên vùng; đọc lỗi thì giữ hành vi live (vẫn hiện).
    try {
      var zoneSt = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
      if (zoneSt && zoneSt.loadSettings && zoneSt.loadSettings().showZoneTitle === false) return;
    } catch (e) {}
    var chip = document.getElementById('zone-title');
    var nameEl = document.getElementById('zone-title-name');
    var descEl = document.getElementById('zone-title-desc');
    if (!chip || !nameEl) return;

    nameEl.textContent = name || '';
    if (descEl) descEl.textContent = desc || '';

    chip.classList.remove('hidden');
    if (zoneTitleTimer) clearTimeout(zoneTitleTimer);
    zoneTitleTimer = setTimeout(function () {
      chip.classList.add('hidden');
    }, 3500);
  }

  function openZoneModal() {
    if (audioAPI) audioAPI.playClick();
    var modal = document.getElementById('zone-modal');
    var titleEl = document.getElementById('zone-modal-title');
    var listEl = document.getElementById('zone-modal-list');
    if (!modal) return;

    if (titleEl) {
      titleEl.textContent = 'BẢN ĐỒ TỔNG QUAN — CHẠM ĐỂ ĐI';
    }

    renderOverviewGrid();

    if (listEl) {
      listEl.innerHTML = '';
      var zones = (mapData && mapData.zones) ? mapData.zones : [];
      if (zones.length === 0) {
        listEl.innerHTML = '<div class="zone-item"><div class="zone-item-desc">Khu vực tự nhiên, không phân khu riêng biệt.</div></div>';
      } else {
        var currentZ = (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.getCurrentZone) ? window.GameEngine.getCurrentZone() : null;
        for (var i = 0; i < zones.length; i++) {
          var z = zones[i];
          var isCur = currentZ ? (currentZ.id === z.id) : (player && z.rect && player.x >= z.rect.x && player.x <= z.rect.x + z.rect.w && player.y >= z.rect.y && player.y <= z.rect.y + z.rect.h);
          var itemDiv = document.createElement('div');
          itemDiv.className = 'zone-item' + (isCur ? ' active-zone' : '');
          var headerDiv = document.createElement('div');
          headerDiv.className = 'zone-item-header';
          var nameSpan = document.createElement('span');
          nameSpan.className = 'zone-item-name';
          nameSpan.textContent = z.name;
          headerDiv.appendChild(nameSpan);
          if (isCur) {
            var tagSpan = document.createElement('span');
            tagSpan.className = 'current-tag';
            tagSpan.textContent = 'Hiện tại';
            headerDiv.appendChild(tagSpan);
          }
          itemDiv.appendChild(headerDiv);
          var descDiv = document.createElement('div');
          descDiv.className = 'zone-item-desc';
          descDiv.textContent = z.desc || '';
          itemDiv.appendChild(descDiv);
          // Đợt 6 (mục 11): chạm vào khu -> tự tìm đường tới tâm khu
          (function (zone) {
            itemDiv.addEventListener('click', function () {
              closeZoneModal();
              if (zone.rect && typeof window !== 'undefined' && window.GameEngine && window.GameEngine.pathToPoint) {
                window.GameEngine.pathToPoint(zone.rect.x + zone.rect.w / 2, zone.rect.y + zone.rect.h / 2);
              }
            });
          })(z);
          listEl.appendChild(itemDiv);
        }
      }
    }

    modal.classList.remove('hidden');
  }

  function closeZoneModal() {
    if (audioAPI) audioAPI.playClick();
    var modal = document.getElementById('zone-modal');
    if (modal) modal.classList.add('hidden');
  }

  // Đợt 6 (mục 11) & DANMAP: lưới bản đồ trong bản đồ tổng quan — chạm để di chuyển qua mạng cổng/Đài Truyền Tống
  var OVERVIEW_MAP_IDS = ['mieu_hoang', 'rung-doc', 'tong-mon', 'dai-dien', 'phong-luyen-dan', 'dai-truyen-tong', 'son-coc', 'vinh-ngu-dinh', 'ho-bang', 'mo-lua', 'hoang-mac', 'kiem-trung', 'bi-canh-ngu-hanh'];

  function renderOverviewGrid() {
    var grid = document.getElementById('overview-map-grid');
    if (!grid) return;
    grid.innerHTML = '';
    var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : null;
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    var rank = (st && st.getRealmRank && player) ? st.getRealmRank(player) : 0;
    var curId = mapData ? mapData.id : null;
    for (var i = 0; i < OVERVIEW_MAP_IDS.length; i++) {
      (function (mid) {
        var def = null;
        if (holder && holder.getMap) {
          def = holder.getMap(mid);
          if (!def && mid.indexOf('_') >= 0) def = holder.getMap(mid.replace('_', '-'));
          if (!def && mid.indexOf('-') >= 0) def = holder.getMap(mid.replace('-', '_'));
        }
        var realId = def ? def.id : mid;
        var isCurrent = curId === realId;
        var locked = !!(def && def.minRealmRank && rank < def.minRealmRank);
        var card = document.createElement('button');
        card.type = 'button';
        card.className = 'overview-map-card' + (isCurrent ? ' is-current' : '') + (locked ? ' is-locked' : '');
        var nameSpan = document.createElement('span');
        nameSpan.className = 'overview-map-name';
        nameSpan.textContent = def ? def.name : mid;
        card.appendChild(nameSpan);
        var subSpan = document.createElement('span');
        subSpan.className = 'overview-map-sub';
        subSpan.textContent = isCurrent ? 'Đang ở đây' : (locked ? ('Cần ' + (def.minRealmLabel || '')) : 'Chạm để đi');
        card.appendChild(subSpan);
        card.addEventListener('click', function () {
          if (isCurrent) { showToast('Bạn đang ở ' + (def ? def.name : mid)); return; }
          closeZoneModal();
          if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.travelToMap) {
            window.GameEngine.travelToMap(realId);
          }
        });
        grid.appendChild(card);
      })(OVERVIEW_MAP_IDS[i]);
    }
  }

  var TELEPORT_ZONE_BTNS = [
    { id: 'teleport-btn-hobang', mapId: 'ho-bang' },
    { id: 'teleport-btn-molua', mapId: 'mo-lua' },
    { id: 'teleport-btn-hoangmac', mapId: 'hoang-mac' },
    { id: 'teleport-btn-kiemtrung', mapId: 'kiem-trung' },
    { id: 'teleport-btn-bicanh', mapId: 'bi-canh-ngu-hanh' }
  ];

  function refreshTeleportLocks() {
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    var md = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : null;
    if (!st || !st.getRealmRank || !player || !md || !md.getMap) return;
    var rank = st.getRealmRank(player);
    for (var i = 0; i < TELEPORT_ZONE_BTNS.length; i++) {
      var z = TELEPORT_ZONE_BTNS[i];
      var btn = document.getElementById(z.id);
      var map = md.getMap(z.mapId);
      if (!btn || !map) continue;
      if (!btn.dataset.baseLabel) btn.dataset.baseLabel = btn.textContent;
      var locked = !!(map.minRealmRank && rank < map.minRealmRank);
      btn.classList.toggle('teleport-locked', locked);
      btn.textContent = locked ? (btn.dataset.baseLabel + ' — cần ' + (map.minRealmLabel || '')) : btn.dataset.baseLabel;
    }
  }

  function openTeleportModal() {
    if (audioAPI) audioAPI.playClick();
    var modal = document.getElementById('teleport-modal');
    if (modal) modal.classList.remove('hidden');
    refreshTeleportLocks();
  }

  function closeTeleportModal() {
    if (audioAPI) audioAPI.playClick();
    var modal = document.getElementById('teleport-modal');
    if (modal) modal.classList.add('hidden');
  }

  // Đồng bộ nút hành động theo ngữ cảnh (engine gọi khi ngữ cảnh đổi)
  var lastActionMode = '';
  function setActionMode(mode, label) {
    if (mode === lastActionMode) return;
    lastActionMode = mode;
    var btn = document.getElementById('btn-action');
    if (!btn) return;
    btn.classList.remove('action-mode-attack', 'action-mode-talk', 'action-mode-pickup', 'action-mode-interact');
    btn.classList.add('action-mode-' + mode);
    var labelEl = document.getElementById('action-label');
    if (labelEl) labelEl.textContent = label || 'Đánh';
    btn.setAttribute('aria-label', label || 'Đánh');
  }

  // Đồng bộ nút tự tìm đường: ẩn khi không có mục tiêu nhiệm vụ; đang đi thì hiện trạng thái Dừng
  var lastAutoBtnState = '';
  function syncAutoPathButton() {
    var btn = document.getElementById('btn-auto-path');
    if (!btn || !player) return;
    var q = player.quests || {};
    var sectStage = (q.sectStage !== undefined) ? q.sectStage : 0;
    // Đợt 6: chuỗi chính + bước dự phòng luôn có mục tiêu — nút chỉ ẩn khi engine báo không còn mục tiêu nào
    var hasTarget = !q.talked_linhnhi || !q.huntCompleted || sectStage < 4 || (q.mainStage || 0) >= 1;
    if (!hasTarget && typeof window !== 'undefined' && window.GameEngine && window.GameEngine.hasQuestTarget) {
      hasTarget = window.GameEngine.hasQuestTarget();
    }
    var active = !!(typeof window !== 'undefined' && window.GameEngine && window.GameEngine.isAutoPathActive && window.GameEngine.isAutoPathActive());
    var stateKey = (hasTarget ? '1' : '0') + (active ? '1' : '0');
    if (stateKey === lastAutoBtnState) return;
    lastAutoBtnState = stateKey;
    if (!hasTarget && !active) {
      btn.classList.add('hidden');
      return;
    }
    btn.classList.remove('hidden');
    btn.textContent = active ? 'Đang đi… — Dừng' : 'Tự Tìm Đường';
    btn.classList.toggle('auto-walking', active);
  }

  /**
   * Đẩy bộ cài đặt âm thanh xuống cả ba hệ: GameAudio (SFX + nhạc cũ),
   * GameMusic (nhạc theo map + môi trường, Đợt 3) và GameVoice (lồng tiếng, Đợt 3).
   */
  function applyAudioSettings(s) {
    if (!s) return;
    var muted = !!s.muted;
    if (audioAPI) {
      audioAPI.setMusicVolume(muted ? 0 : s.musicVol);
      audioAPI.setSfxVolume(muted ? 0 : s.sfxVol);
    }
    if (typeof window !== 'undefined' && window.GameMusic) {
      window.GameMusic.setMusicVolume(s.musicVol);
      window.GameMusic.setAmbienceVolume(s.ambVol != null ? s.ambVol : 0.6);
      window.GameMusic.setMuted(muted);
    }
    if (typeof window !== 'undefined' && window.GameVoice) {
      window.GameVoice.setVolume(s.voiceVol != null ? s.voiceVol : 0.9);
      window.GameVoice.setEnabled(s.voiceEnabled !== false);
      window.GameVoice.setMuted(muted);
    }
  }

  // ---------- HIỂN THỊ (Đợt 3, Note 8) ----------
  var JOY_SCALES = { nho: 0.85, vua: 1, lon: 1.2 };

  function clampUiScale(v) {
    var n = Number(v);
    if (!isFinite(n)) return 1;
    return Math.min(1.2, Math.max(0.85, n));
  }

  /**
   * Đẩy cài đặt hiển thị xuống thật: biến CSS --ui-scale (cỡ HUD) và
   * --ctl-scale (cỡ cụm nút chạm) trên :root + cờ chất lượng cho engine.
   */
  function applyDisplaySettings(s) {
    if (!s || typeof document === 'undefined') return;
    var root = document.documentElement;
    if (root && root.style) {
      root.style.setProperty('--ui-scale', String(clampUiScale(s.uiScale)));
      root.style.setProperty('--ctl-scale', String(JOY_SCALES[s.joySize] || 1));
    }
    if (typeof window !== 'undefined' && window.GameEngine && window.GameEngine.setQuality) {
      window.GameEngine.setQuality(s.quality || 'cao');
    }
    if (typeof applyExtraDisplaySettings === 'function') applyExtraDisplaySettings(s);
    updateFullscreenButton();
  }

  function updateFullscreenButton() {
    var btn = typeof document !== 'undefined' ? document.getElementById('btn-fullscreen-toggle') : null;
    if (!btn) return;
    btn.textContent = document.fullscreenElement ? 'Thoát toàn màn hình' : 'Bật toàn màn hình';
  }

  function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else if (document.documentElement && document.documentElement.requestFullscreen) {
        var p = document.documentElement.requestFullscreen();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) { /* Trình duyệt chặn (thiếu cử chỉ người dùng) — bỏ qua lặng lẽ */ }
  }

  function wireDisplayControls() {
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    if (!st) return;
    stateAPI = st;

    var slider = document.getElementById('setting-ui-scale');
    if (slider && !slider.dataset.wired) {
      slider.dataset.wired = '1';
      slider.addEventListener('input', function () {
        var merged = st.saveSettings({ uiScale: clampUiScale(Number(slider.value) / 100) });
        var valEl = document.getElementById('setting-ui-scale-val');
        if (valEl) valEl.textContent = slider.value + '%';
        applyDisplaySettings(merged);
      });
    }

    var bindSelect = function (id, key) {
      var el = document.getElementById(id);
      if (!el || el.dataset.wired) return;
      el.dataset.wired = '1';
      el.addEventListener('change', function () {
        var patch = {};
        patch[key] = el.value;
        applyDisplaySettings(st.saveSettings(patch));
      });
    };
    bindSelect('setting-joy-size', 'joySize');
    bindSelect('setting-quality', 'quality');

    var fsBtn = document.getElementById('btn-fullscreen-toggle');
    if (fsBtn && !fsBtn.dataset.wired) {
      fsBtn.dataset.wired = '1';
      fsBtn.addEventListener('click', toggleFullscreen);
    }
    if (!document.dataset || !document.dataset.fsWired) {
      if (document.dataset) document.dataset.fsWired = '1';
      document.addEventListener('fullscreenchange', updateFullscreenButton);
    }
  }

  function refreshDisplayControls() {
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    if (!st) return;
    var s = st.loadSettings();
    var slider = document.getElementById('setting-ui-scale');
    if (slider) slider.value = Math.round(clampUiScale(s.uiScale) * 100);
    var valEl = document.getElementById('setting-ui-scale-val');
    if (valEl) valEl.textContent = Math.round(clampUiScale(s.uiScale) * 100) + '%';
    var joy = document.getElementById('setting-joy-size');
    if (joy) joy.value = JOY_SCALES[s.joySize] ? s.joySize : 'vua';
    var qual = document.getElementById('setting-quality');
    if (qual) qual.value = (s.quality === 'thap' || s.quality === 'trung' || s.quality === 'cao' || s.quality === 'tu_dong') ? s.quality : 'cao';
    updateFullscreenButton();
  }

  function refreshSettingsControls() {
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    if (!st) return;
    var s = st.loadSettings();
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.value = Math.round(v * 100); };
    var setChk = function (id, on) { var el = document.getElementById(id); if (el) el.checked = !!on; };
    set('setting-music-vol', s.musicVol);
    set('setting-sfx-vol', s.sfxVol);
    set('setting-amb-vol', s.ambVol != null ? s.ambVol : 0.6);
    set('setting-voice-vol', s.voiceVol != null ? s.voiceVol : 0.9);
    setChk('setting-voice-toggle', s.voiceEnabled !== false);
    setChk('setting-mute-toggle', !!s.muted);
    setChk('setting-arrow-toggle', s.arrowGuidance !== false);
    setChk('setting-flourish-toggle', s.flourishEffects !== false);
    // Đợt 6 (mục 15): các hàng bổ sung phải khôi phục đúng giá trị đã lưu
    setChk('setting-shake-toggle', s.screenShake !== false);
    setChk('setting-damage-toggle', s.showDamageNumbers !== false);
    setChk('setting-autopickup-toggle', !!s.autoPickup);
    var joyModeEl = document.getElementById('setting-joy-mode');
    if (joyModeEl) joyModeEl.value = (s.joystickMode === 'linh_hoat') ? 'linh_hoat' : 'co_dinh';
    var zoomValEl = document.getElementById('setting-zoom-val');
    if (zoomValEl) zoomValEl.textContent = Math.round(((typeof s.zoom === 'number') ? s.zoom : 1) * 100) + '%';
    // Đợt 6 (mục 15): khôi phục trạng thái các điều khiển bổ sung
    var setRange = function (id, valId, val, suffix) {
      var el = document.getElementById(id);
      if (el) el.value = String(Math.round(val * 100));
      var v = document.getElementById(valId);
      if (v) v.textContent = Math.round(val * 100) + suffix;
    };
    setRange('setting-opacity', 'setting-opacity-val', (typeof s.ctlOpacity === 'number') ? s.ctlOpacity : 1, '%');
    setRange('setting-brightness', 'setting-brightness-val', (typeof s.brightness === 'number') ? s.brightness : 1, '%');
    setRange('setting-joy-deadzone', 'setting-joy-deadzone-val', (typeof s.joyDeadzone === 'number') ? s.joyDeadzone : 0.15, '%');
    setChk('setting-hide-hat', !!s.hideHat);
    setChk('setting-lefty', !!s.lefty);
    setChk('setting-clock-toggle', !!s.showClock);
    setChk('setting-duck-toggle', s.duckMusic !== false);
    setChk('setting-idle-mute', !!s.idleMute);
    setChk('setting-telegraph-toggle', s.showBossTelegraph !== false);
    setChk('setting-monster-hp-toggle', !!s.showMonsterHpText);
    setChk('setting-ring-toggle', !!s.showAggroRing);
    setChk('setting-dest-dot-toggle', s.minimapDestDot !== false);
    // P2K đợt sửa tab Thông báo
    setChk('setting-toast-toggle', s.showToasts !== false);
    setChk('setting-zone-title-toggle', s.showZoneTitle !== false);
    var dlgSel = document.getElementById('setting-dialog-size');
    if (dlgSel) dlgSel.value = s.dialogTextSize || 'vua';
    var rankSel = document.getElementById('setting-autopickup-rank');
    if (rankSel) rankSel.value = String(s.autoPickupRank || 1);
    var fpsSel = document.getElementById('setting-fps');
    if (fpsSel) fpsSel.value = String(s.fpsLimit || 60);
    var clSel = document.getElementById('setting-control-layout');
    if (clSel) clSel.value = (s.controlLayout === 'A' || s.controlLayout === 'B' || s.controlLayout === 'C') ? s.controlLayout : 'C';
    var tlSel = document.getElementById('setting-target-lock');
    if (tlSel) tlSel.value = (s.targetLockMode === 'nearest' || s.targetLockMode === 'attacking' || s.targetLockMode === 'lowestHp') ? s.targetLockMode : 'nearest';
    var camSel2 = document.getElementById('setting-camera-dist');
    if (camSel2) {
      var zv = (typeof s.zoom === 'number') ? s.zoom : 1;
      camSel2.value = zv >= 1.15 ? 'gan' : (zv <= 0.9 ? 'xa' : 'vua');
    }
    refreshDisplayControls();
  }

  function wireSettingsControls() {
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    if (!st) return;
    stateAPI = st;
    var bind = function (id, key, isToggle) {
      var el = document.getElementById(id);
      if (!el || el.dataset.wired) return;
      el.dataset.wired = '1';
      el.addEventListener('input', function () {
        var patch = {};
        patch[key] = isToggle ? el.checked : (Number(el.value) / 100);
        var merged = st.saveSettings(patch);
        applyAudioSettings(merged);
      });
    };
    bind('setting-music-vol', 'musicVol', false);
    bind('setting-sfx-vol', 'sfxVol', false);
    bind('setting-amb-vol', 'ambVol', false);
    bind('setting-voice-vol', 'voiceVol', false);
    bind('setting-voice-toggle', 'voiceEnabled', true);
    bind('setting-mute-toggle', 'muted', true);
    bind('setting-arrow-toggle', 'arrowGuidance', true);
    bind('setting-flourish-toggle', 'flourishEffects', true);
    // Đợt 6 (mục 15): rung màn hình / số sát thương / tự nhặt đồ — engine đọc trực tiếp các khóa này mỗi khung hình
    bind('setting-shake-toggle', 'screenShake', true);
    bind('setting-damage-toggle', 'showDamageNumbers', true);
    bind('setting-autopickup-toggle', 'autoPickup', true);
    var joyModeEl = document.getElementById('setting-joy-mode');
    if (joyModeEl && !joyModeEl.dataset.wired) {
      joyModeEl.dataset.wired = '1';
      joyModeEl.addEventListener('change', function () {
        st.saveSettings({ joystickMode: joyModeEl.value });
        showToast(joyModeEl.value === 'linh_hoat' ? 'Cần gậy: Linh hoạt (hiện tại điểm chạm)' : 'Cần gậy: Cố định');
      });
    }
    var clEl = document.getElementById('setting-control-layout');
    if (clEl && !clEl.dataset.wired) {
      clEl.dataset.wired = '1';
      clEl.addEventListener('change', function () {
        var merged = st.saveSettings({ controlLayout: clEl.value });
        applyControlLayout(merged);
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.showToast) window.GameUI.showToast('Bố cục điều khiển: ' + clEl.value);
      });
    }
    var tlEl = document.getElementById('setting-target-lock');
    if (tlEl && !tlEl.dataset.wired) {
      tlEl.dataset.wired = '1';
      tlEl.addEventListener('change', function () {
        st.saveSettings({ targetLockMode: tlEl.value });
      });
    }
    wireDisplayControls();
  }

  var SETTINGS_TAB_MAP = {
    'ÂM THANH': 'audio',
    'HIỂN THỊ': 'visual',
    'ĐIỀU KHIỂN': 'control',
    'TRÒ CHƠI & CHỈ ĐƯỜNG': 'game',
    'LINH THÚ': 'game',
    'HIỂN THỊ & ĐIỀU KHIỂN (BỔ SUNG)': 'visual',
    'CHIẾN ĐẤU & BẢN ĐỒ': 'game',
    'THÔNG BÁO': 'notif',
    'CÔNG CỤ & HỖ TRỢ': 'account'
  };

  function setupSettingsTabs() {
    var tabsWrap = document.getElementById('settings-tabs');
    if (!tabsWrap || tabsWrap.dataset.ready) return;
    var body = document.querySelector('.settings-body');
    if (!body) return;
    var nodes = Array.prototype.slice.call(body.children);
    var currentTab = 'audio';
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.classList && (node.classList.contains('settings-tabs') || node.classList.contains('settings-search-wrap') || node.classList.contains('settings-tab-reset'))) {
        node.dataset.tab = 'all';
        continue;
      }
      if (node.classList && node.classList.contains('settings-section-title')) {
        var title = (node.textContent || '').trim().toUpperCase();
        currentTab = SETTINGS_TAB_MAP[title] || currentTab;
        node.dataset.tab = currentTab;
      } else {
        if (!node.dataset.tab) node.dataset.tab = currentTab;
      }
    }
    var btns = tabsWrap.querySelectorAll('.settings-tab');
    for (var b = 0; b < btns.length; b++) {
      btns[b].addEventListener('click', (function (btn) {
        return function () {
          for (var x = 0; x < btns.length; x++) btns[x].classList.remove('active');
          btn.classList.add('active');
          var tab = btn.dataset.tab;
          for (var j = 0; j < nodes.length; j++) {
            var nd = nodes[j];
            if (nd.dataset.tab === 'all') continue;
            var show = (nd.dataset.tab === tab);
            nd.classList.toggle('hidden', !show);
          }
        };
      })(btns[b]));
    }
    // initial active
    var activeBtn = tabsWrap.querySelector('.settings-tab.active') || btns[0];
    if (activeBtn) activeBtn.click();
    tabsWrap.dataset.ready = '1';
  }

  function wireSettingsSearch() {
    var input = document.getElementById('settings-search');
    if (!input || input.dataset.wired) return;
    input.dataset.wired = '1';
    input.addEventListener('input', function () {
      var q = (input.value || '').trim().toLowerCase();
      if (!q) return;
      var items = document.querySelectorAll('.settings-body .setting-item');
      for (var i = 0; i < items.length; i++) {
        var txt = (items[i].textContent || '').toLowerCase();
        if (txt.indexOf(q) !== -1) {
          var tab = items[i].dataset.tab;
          if (tab && tab !== 'all') {
            var btn = document.querySelector('#settings-tabs .settings-tab[data-tab="' + tab + '"]');
            if (btn) btn.click();
          }
          try { items[i].scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { items[i].scrollIntoView(); }
          items[i].classList.add('settings-highlight');
          (function (el) { setTimeout(function () { el.classList.remove('settings-highlight'); }, 1500); })(items[i]);
          break;
        }
      }
    });
  }

  function resetSettingsTabValues(tab) {
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : null);
    if (!st) return;
    var def = st.defaultSettings();
    var patch = {};
    if (tab === 'audio') {
      patch.musicVol = def.musicVol; patch.sfxVol = def.sfxVol; patch.ambVol = def.ambVol; patch.voiceVol = def.voiceVol;
      patch.voiceEnabled = def.voiceEnabled; patch.muted = def.muted; patch.duckMusic = def.duckMusic; patch.idleMute = def.idleMute;
    } else if (tab === 'visual') {
      patch.uiScale = def.uiScale; patch.joySize = def.joySize; patch.quality = def.quality; patch.zoom = def.zoom;
      patch.flourishEffects = def.flourishEffects; patch.screenShake = def.screenShake; patch.showDamageNumbers = def.showDamageNumbers;
      patch.brightness = def.brightness; patch.ctlOpacity = def.ctlOpacity; patch.hideHat = def.hideHat; patch.showClock = def.showClock;
      patch.dialogTextSize = def.dialogTextSize; patch.lefty = def.lefty;
    } else if (tab === 'control') {
      patch.joystickMode = def.joystickMode; patch.joyDeadzone = def.joyDeadzone; patch.lefty = def.lefty;
      patch.ctlOpacity = def.ctlOpacity; patch.controlLayout = def.controlLayout; patch.targetLockMode = def.targetLockMode;
    } else if (tab === 'game') {
      patch.arrowGuidance = def.arrowGuidance; patch.autoPickup = def.autoPickup; patch.autoPickupRank = def.autoPickupRank;
      patch.showBossTelegraph = def.showBossTelegraph; patch.showMonsterHpText = def.showMonsterHpText; patch.showAggroRing = def.showAggroRing;
      patch.minimapDestDot = def.minimapDestDot; patch.targetLockMode = def.targetLockMode; patch.fpsLimit = def.fpsLimit;
    } else if (tab === 'notif') {
      patch.showToasts = def.showToasts; patch.showZoneTitle = def.showZoneTitle;
    } else if (tab === 'account') {
      // Tab Tài khoản toàn nút hành động; chỉ 2 ô nhập có giá trị: hẹn giờ (mặc định 25)
      // và mã quà tặng (mặc định rỗng). Ô mã cấu hình là bảng nháp xuất/nhập nên không xóa.
      var timerEl = document.getElementById('timer-minutes');
      if (timerEl) timerEl.value = '25';
      var giftEl = document.getElementById('giftcode-input');
      if (giftEl) giftEl.value = '';
      return;
    } else {
      return;
    }
    var merged = st.saveSettings(patch);
    if (typeof refreshSettingsControls === 'function') refreshSettingsControls();
    if (typeof refreshDisplayControls === 'function') refreshDisplayControls();
    if (typeof applyDisplaySettings === 'function') applyDisplaySettings(merged);
    if (typeof applyExtraDisplaySettings === 'function') applyExtraDisplaySettings(merged);
  }

  function wireSettingsTabReset() {
    var btn = document.getElementById('btn-reset-settings-tab');
    if (!btn || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', function () {
      var active = document.querySelector('#settings-tabs .settings-tab.active');
      var tab = active ? active.dataset.tab : 'audio';
      resetSettingsTabValues(tab);
    });
  }

  function openSettingsModal() {
    var modal = document.getElementById('settings-modal');
    if (!modal) return;
    wireSettingsControls();
    setupSettingsTabs();
    wireSettingsSearch();
    wireSettingsTabReset();
    refreshSettingsControls();
    modal.classList.remove('hidden');
    // Ở màn hình bắt đầu, initUI chưa chạy nên nút đóng chưa có sự kiện: gắn tại đây (một lần duy nhất)
    var closeBtn = document.getElementById('close-settings');
    if (closeBtn && !closeBtn.dataset.closeWired) {
      closeBtn.dataset.closeWired = '1';
      closeBtn.addEventListener('click', function () {
        modal.classList.add('hidden');
      });
    }
  }


  // ================= ĐỢT N2: BẢNG LINH THÚ =================
  var selectedLinhThuPetId = null;
  var lastPetBtnRefreshMs = 0;
  var lastTameBtnState = null;
  var lastHarmonyBtnState = null;
  var LT_ELEM_NAMES = { moc: 'Mộc', thuy: 'Thủy', hoa: 'Hỏa', tho: 'Thổ', kim: 'Kim' };

  function getLinhThuApi() {
    return (typeof window !== 'undefined') ? window.GameLinhThu : null;
  }

  function ltEl(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }

  function ltActionBtn(label, fn, disabled) {
    var b = ltEl('button', 'btn wood lt-btn', label);
    b.type = 'button';
    if (disabled) b.disabled = true;
    b.addEventListener('click', function (e) { e.stopPropagation(); fn(); });
    return b;
  }

  function ltSaveAndRerender() {
    if (stateAPI) stateAPI.savePlayer(player);
    renderLinhThuPanel();
    refreshHUD();
  }

  function fmtRemain(ms) {
    if (ms <= 0) return 'xong';
    var s = Math.ceil(ms / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var ss = s % 60;
    if (h > 0) return h + ' giờ ' + m + ' phút';
    if (m > 0) return m + ' phút ' + ss + ' giây';
    return ss + ' giây';
  }

  function openLinhThu() {
    var lt = getLinhThuApi();
    if (!lt || !player) return;
    lt.ensureState(player);
    renderLinhThuPanel();
    var modal = document.getElementById('linh-thu-modal');
    if (modal) modal.classList.remove('hidden');
    if (audioAPI) audioAPI.playClick();
  }

  function closeLinhThu() {
    var modal = document.getElementById('linh-thu-modal');
    if (modal) modal.classList.add('hidden');
  }

  function openSaddlebag() {
    var lt = getLinhThuApi();
    if (!lt || !player) return;
    var pet = lt.getMainPet(player);
    var check = lt.canOpenSaddlebag(player, pet);
    if (!check.ok) { showToast(check.reason); return; }
    var c = lt.ensureSaddlebag(player, pet);
    if (!c) { showToast('Không mở được túi yên lúc này.'); return; }
    selectedBagContainerId = c.id;
    closeLinhThu();
    openBagModal();
  }

  function renderLinhThuPanel() {
    var lt = getLinhThuApi();
    if (!lt || !player) return;
    var s = lt.ensureState(player);
    var body = document.getElementById('linh-thu-body');
    if (!body) return;
    body.innerHTML = '';
    var defs = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS : {};
    var now = Date.now();

    body.appendChild(ltEl('div', 'lt-section-title', 'THÚ ĐI CÙNG (' + s.companions.length + ')'));
    if (!s.companions.length) {
      body.appendChild(ltEl('div', 'lt-empty', 'Chưa có linh thú. Đánh quái tới ≤20% máu rồi dùng nút Thuần Phục, hoặc ấp trứng. Gặp Tuần Thú Sư ở tông môn để nhận Linh Thú Hoàn đầu tiên.'));
    }
    for (var i = 0; i < s.companions.length; i++) {
      (function (pet) {
        var spec = lt.species(pet.speciesId) || { name: pet.speciesId, element: 'moc' };
        var row = ltEl('div', 'lt-pet-row' + (selectedLinhThuPetId === pet.id ? ' selected' : ''));
        var down = lt.isDown(pet, now);
        row.appendChild(ltEl('div', 'lt-pet-head',
          (s.mainId === pet.id ? '★ ' : '') + spec.name + ' · ' + (LT_ELEM_NAMES[spec.element] || spec.element) +
          ' · ' + pet.stage + ' · Cấp ' + pet.level + ' · ' + pet.quality +
          (down ? ' · Dưỡng thương ' + fmtRemain(pet.downUntil - now) : '')));
        row.appendChild(ltEl('div', 'lt-pet-sub',
          'Máu ' + Math.ceil(pet.hp) + '/' + pet.hpMax + ' · Công ' + (pet.attack || 0) +
          ' · Hảo cảm ' + Math.floor(pet.affection || 0) + '/100' +
          (s.houseGuardPetId === pet.id ? ' · Đang giữ ruộng' : '') +
          (s.isRiding && s.ridingPetId === pet.id ? ' · Đang cưỡi' : '')));
        var barWrap = ltEl('div', 'lt-aff-bar');
        var barFill = ltEl('div', 'lt-aff-fill');
        barFill.style.width = Math.max(0, Math.min(100, pet.affection || 0)) + '%';
        barWrap.appendChild(barFill);
        row.appendChild(barWrap);
        row.addEventListener('click', function () {
          selectedLinhThuPetId = pet.id;
          renderLinhThuPanel();
        });
        body.appendChild(row);
      })(s.companions[i]);
    }

    var sel = null;
    for (var si = 0; si < s.companions.length; si++) if (s.companions[si].id === selectedLinhThuPetId) sel = s.companions[si];
    if (!sel && s.companions.length) sel = s.companions[0];
    if (sel) {
      selectedLinhThuPetId = sel.id;
      var spec2 = lt.species(sel.speciesId) || { name: sel.speciesId, element: 'moc', skills: [] };
      body.appendChild(ltEl('div', 'lt-section-title', 'CHI TIẾT: ' + spec2.name.toUpperCase()));
      var detail = ltEl('div', 'lt-detail');
      detail.appendChild(ltEl('div', 'lt-line', 'Hệ: ' + (LT_ELEM_NAMES[spec2.element] || spec2.element) + ' · Sở trường: ' + (spec2.work || '') + ' · Kinh nghiệm: ' + (sel.exp || 0) + '/' + (sel.level * 10)));
      var allSkills = spec2.skills || [];
      var skillLine = 'Chiêu: ';
      for (var k = 0; k < allSkills.length; k++) {
        skillLine += (k > 0 ? ', ' : '') + allSkills[k] + ((sel.skills || []).indexOf(allSkills[k]) >= 0 ? '' : ' (khóa)');
      }
      detail.appendChild(ltEl('div', 'lt-line', skillLine));
      detail.appendChild(ltEl('div', 'lt-line', 'Hợp kích: ' + (lt.canHarmony(sel) ? 'SẴN SÀNG (hảo cảm ≥60)' : 'chưa mở (cần hảo cảm 60, đang ' + Math.floor(sel.affection || 0) + ')')));
      body.appendChild(detail);

      var btnRow = ltEl('div', 'lt-btn-row');
      var downSel = lt.isDown(sel, now);
      btnRow.appendChild(ltActionBtn(s.mainId === sel.id ? 'Đang là thú chính' : 'Chọn làm thú chính', function () {
        if (s.isRiding && s.ridingPetId !== sel.id) lt.dismount(s);
        if (lt.setMain(s, sel.id)) showToast('Đã chọn ' + spec2.name + ' làm thú chính.');
        else showToast('Không chọn được (thú đang dưỡng thương).');
        ltSaveAndRerender();
      }, s.mainId === sel.id || downSel));
      var baitId = lt.BAIT_MAP[spec2.element];
      var baitDef = defs[baitId];
      btnRow.appendChild(ltActionBtn('Cho ăn (+5 hảo cảm, tốn 1 ' + (baitDef ? baitDef.name : baitId) + ')', function () {
        if (!stateAPI || stateAPI.countItemInBag(player, baitId) < 1) { showToast('Thiếu ' + (baitDef ? baitDef.name : baitId) + ' để cho ăn.'); return; }
        stateAPI.removeItemFromBag(player, baitId, 1);
        lt.feedPet(sel);
        showToast(spec2.name + ' rất thích! Hảo cảm +' + lt.CONSTANTS.AFFECTION_PER_FEED + '.');
        ltSaveAndRerender();
      }, downSel));
      btnRow.appendChild(ltActionBtn(s.houseGuardPetId === sel.id ? 'Bỏ giữ ruộng' : 'Gán giữ ruộng', function () {
        if (s.houseGuardPetId === sel.id) lt.setGuard(s, null);
        else if (lt.setGuard(s, sel.id, Date.now())) showToast(spec2.name + ' sẽ ở nhà giữ ruộng.');
        else showToast('Không gán được (thú đang dưỡng thương).');
        ltSaveAndRerender();
      }, downSel));
      if (s.isRiding && s.ridingPetId === sel.id) {
        btnRow.appendChild(ltActionBtn('Xuống thú', function () { lt.dismount(s); showToast('Đã xuống thú.'); ltSaveAndRerender(); }));
      } else {
        btnRow.appendChild(ltActionBtn('Cưỡi (cần rank 7+, thú chính)', function () {
          var rank = (stateAPI && stateAPI.getRealmRank) ? stateAPI.getRealmRank(player) : 1;
          if (lt.mount(s, sel.id, rank)) showToast('Đã cưỡi ' + spec2.name + ' — tốc độ tăng ngoài trận.');
          else showToast('Chưa cưỡi được: cần là thú chính, rank 7+ và thú khỏe.');
          ltSaveAndRerender();
        }, s.mainId !== sel.id || downSel));
      }
      if (downSel) {
        btnRow.appendChild(ltActionBtn('Hồi phục bằng Đan Thú', function () {
          if (!stateAPI || stateAPI.countItemInBag(player, 'dan-thu') < 1) { showToast('Thiếu Đan Thú (đổi ở Tuần Thú Sư hoặc rơi từ tinh anh).'); return; }
          stateAPI.removeItemFromBag(player, 'dan-thu', 1);
          lt.recover(sel, Date.now(), 'dan-thu');
          showToast(spec2.name + ' đã hồi phục!');
          ltSaveAndRerender();
        }));
      }
      btnRow.appendChild(ltActionBtn('Cho vào chuồng', function () {
        lt.sendToBarn(s, sel.id);
        selectedLinhThuPetId = null;
        showToast(spec2.name + ' đã vào chuồng.');
        ltSaveAndRerender();
      }));
      btnRow.appendChild(ltActionBtn('Mở Túi Yên', function () { openSaddlebag(); }, !sel.gear || !sel.gear.saddle || s.mainId !== sel.id));
      body.appendChild(btnRow);

      body.appendChild(ltEl('div', 'lt-section-title', 'ĐỒ THÚ'));
      var gearRow = ltEl('div', 'lt-btn-row');
      var gearSlots = [
        { slot: 'saddle', label: 'Yên', itemId: 'yen-linh-thu', note: 'túi yên 12 ô' },
        { slot: 'collar', label: 'Chuông', itemId: 'chuong-linh-thu', note: '+10% sức chiêu' },
        { slot: 'armor', label: 'Giáp', itemId: 'giap-linh-thu', note: '+5 đỡ đòn, +20 máu' }
      ];
      for (var gi = 0; gi < gearSlots.length; gi++) {
        (function (gs) {
          var equipped = sel.gear && sel.gear[gs.slot];
          var gDef = defs[gs.itemId];
          var wrap = ltEl('div', 'lt-gear-slot');
          wrap.appendChild(ltEl('span', 'lt-gear-label', gs.label + ': ' + (equipped ? (gDef ? gDef.name : gs.itemId) + ' (' + gs.note + ')' : 'trống')));
          if (equipped) {
            wrap.appendChild(ltActionBtn('Tháo', function () {
              var prev = lt.unequipPetGear(sel, gs.slot);
              if (prev && stateAPI) stateAPI.addItemToBag(player, prev, 1);
              ltSaveAndRerender();
            }));
          } else {
            wrap.appendChild(ltActionBtn('Mặc (' + (gDef ? gDef.name : gs.itemId) + ')', function () {
              if (!stateAPI || stateAPI.countItemInBag(player, gs.itemId) < 1) { showToast('Trong túi không có ' + (gDef ? gDef.name : gs.itemId) + ' (đổi ở Tuần Thú Sư hoặc rơi từ boss).'); return; }
              stateAPI.removeItemFromBag(player, gs.itemId, 1);
              var prev2 = lt.equipPetGear(sel, gs.slot, gs.itemId);
              if (prev2) stateAPI.addItemToBag(player, prev2, 1);
              ltSaveAndRerender();
            }));
          }
          gearRow.appendChild(wrap);
        })(gearSlots[gi]);
      }
      body.appendChild(gearRow);
    }

    body.appendChild(ltEl('div', 'lt-section-title', 'TRỨNG ĐANG ẤP (' + s.eggs.length + ')'));
    if (!s.eggs.length) body.appendChild(ltEl('div', 'lt-empty', 'Chưa có trứng nào đang ấp.'));
    for (var ei = 0; ei < s.eggs.length; ei++) {
      (function (egg) {
        var eggSpec = lt.species(egg.speciesId) || { name: egg.speciesId };
        var remain = egg.hatchAt - now;
        var row = ltEl('div', 'lt-egg-row');
        row.appendChild(ltEl('div', 'lt-line', 'Trứng ' + (LT_ELEM_NAMES[egg.element] || egg.element) + ' → ' + eggSpec.name + ' · Chăm: ' + (egg.cares || 0) + '/3' + (remain > 0 ? ' · Còn ' + fmtRemain(remain) : ' · ĐÃ ĐỦ GIỜ')));
        var er = ltEl('div', 'lt-btn-row');
        er.appendChild(ltActionBtn('Chăm (+1, tốn 5 Linh Lực)', function () {
          var r = lt.careEgg(s, egg.id, player);
          showToast(r.ok ? 'Đã chăm trứng (' + r.cares + '/3). Chăm đủ 3 lần nở phẩm hiếm.' : r.reason);
          ltSaveAndRerender();
        }, (egg.cares || 0) >= 3));
        er.appendChild(ltActionBtn('Nở', function () {
          var r2 = lt.hatch(s, egg, Date.now());
          if (r2.ok) { selectedLinhThuPetId = r2.pet.id; showToast('Trứng đã nở! ' + eggSpec.name + ' (' + r2.pet.quality + ') đã vào danh sách.'); }
          else showToast(r2.reason);
          ltSaveAndRerender();
        }, remain > 0));
        row.appendChild(er);
        body.appendChild(row);
      })(s.eggs[ei]);
    }

    var bagEggs = [];
    var eggIds = Object.keys(lt.EGG_MAP);
    for (var bi = 0; bi < eggIds.length; bi++) {
      var cnt = stateAPI ? stateAPI.countItemInBag(player, eggIds[bi]) : 0;
      if (cnt > 0) bagEggs.push({ id: eggIds[bi], count: cnt });
    }
    if (bagEggs.length) {
      body.appendChild(ltEl('div', 'lt-section-title', 'TRỨNG TRONG TÚI'));
      for (var bj = 0; bj < bagEggs.length; bj++) {
        (function (be) {
          var ed = defs[be.id];
          var row = ltEl('div', 'lt-egg-row');
          row.appendChild(ltEl('div', 'lt-line', (ed ? ed.name : be.id) + ' ×' + be.count));
          row.appendChild(ltActionBtn('Ấp (30 phút)', function () {
            stateAPI.removeItemFromBag(player, be.id, 1);
            lt.startIncubation(s, be.id, Date.now());
            showToast('Đã bắt đầu ấp ' + (ed ? ed.name : be.id) + '.');
            ltSaveAndRerender();
          }));
          body.appendChild(row);
        })(bagEggs[bj]);
      }
    }

    body.appendChild(ltEl('div', 'lt-section-title', 'CHUỒNG (' + s.barn.length + ')'));
    if (!s.barn.length) body.appendChild(ltEl('div', 'lt-empty', 'Chuồng trống. Thú gục sẽ về đây dưỡng thương.'));
    for (var ci = 0; ci < s.barn.length; ci++) {
      (function (pet) {
        var spec = lt.species(pet.speciesId) || { name: pet.speciesId };
        var down = lt.isDown(pet, now);
        var row = ltEl('div', 'lt-pet-row');
        row.appendChild(ltEl('div', 'lt-pet-head', spec.name + ' · ' + pet.stage + ' · Cấp ' + pet.level + (down ? ' · Dưỡng thương ' + fmtRemain(pet.downUntil - now) : ' · Khỏe')));
        var br = ltEl('div', 'lt-btn-row');
        br.appendChild(ltActionBtn('Đón về', function () {
          var r = lt.recallFromBarn(s, pet.id, Date.now());
          showToast(r.ok ? spec.name + ' đã về đội.' : r.reason);
          ltSaveAndRerender();
        }, down));
        if (down) {
          br.appendChild(ltActionBtn('Hồi phục bằng Đan Thú', function () {
            if (!stateAPI || stateAPI.countItemInBag(player, 'dan-thu') < 1) { showToast('Thiếu Đan Thú.'); return; }
            stateAPI.removeItemFromBag(player, 'dan-thu', 1);
            lt.recover(pet, Date.now(), 'dan-thu');
            showToast(spec.name + ' đã hồi phục!');
            ltSaveAndRerender();
          }));
        }
        row.appendChild(br);
        body.appendChild(row);
      })(s.barn[ci]);
    }

    body.appendChild(ltEl('div', 'lt-section-title', 'THU THẬP KHI VẮNG'));
    var gathered = (s.gathered && s.gathered.items) || [];
    if (!gathered.length) {
      body.appendChild(ltEl('div', 'lt-empty', 'Chưa có gì. Thú ở nhà (trong chuồng hoặc giữ ruộng) gom nguyên liệu theo thời gian vắng, tối đa 20 món/ngày.'));
    } else {
      for (var gi2 = 0; gi2 < gathered.length; gi2++) {
        var gd = defs[gathered[gi2].itemId];
        body.appendChild(ltEl('div', 'lt-line', (gd ? gd.name : gathered[gi2].itemId) + ' ×' + gathered[gi2].count));
      }
      body.appendChild(ltActionBtn('Nhận hết', function () {
        var items = lt.claimGathered(s);
        for (var qi = 0; qi < items.length; qi++) if (stateAPI) stateAPI.addItemToBag(player, items[qi].itemId, items[qi].count);
        showToast('Đã nhận ' + items.length + ' loại vật phẩm thú gom được.');
        ltSaveAndRerender();
      }));
    }
  }

  // Làm tươi trạng thái nút Thuần Phục/Hợp Kích (giới hạn 4 lần/giây để
  // khỏi quét túi mỗi khung hình).
  function refreshPetCombatButtons() {
    if (typeof document === 'undefined') return;
    var nowMs = Date.now();
    if (nowMs - lastPetBtnRefreshMs < 250) return;
    lastPetBtnRefreshMs = nowMs;
    var eng = (typeof window !== 'undefined') ? window.GameEngine : null;
    if (!eng) return;
    var tameBtn = document.getElementById('btn-thuan-phuc');
    if (tameBtn && eng.getTameState) {
      var ts = eng.getTameState();
      var key = ts.available ? '1' : '0:' + ts.reason;
      if (key !== lastTameBtnState) {
        lastTameBtnState = key;
        tameBtn.disabled = !ts.available;
        tameBtn.title = ts.available ? ('Thuần phục (tỉ lệ ' + Math.round((ts.chance || 0) * 100) + '%)') : ts.reason;
        // Đợt UIKIT-INTEGRATE (quyết định 8): ẩn khi không có mục tiêu — chuỗi
        // lý do lấy đúng js/engine.js getTameState ('Chưa chọn quái.' khi chưa
        // chọn quái hoặc quái đã chết; 'Chưa sẵn sàng.' khi chưa vào game).
        // Đã chọn quái nhưng chưa đủ điều kiện thì vẫn hiện (mờ) để thấy lý do.
        var hideTame = !ts.available && (ts.reason === 'Chưa chọn quái.' || ts.reason === 'Chưa sẵn sàng.');
        tameBtn.classList.toggle('uikit-pet-hidden', !!hideTame);
      }
    }
    var harmBtn = document.getElementById('btn-hop-kich');
    if (harmBtn && eng.getHarmonyState) {
      var hs = eng.getHarmonyState();
      var hkey = hs.ready ? '1' : '0:' + hs.reason;
      if (hkey !== lastHarmonyBtnState) {
        lastHarmonyBtnState = hkey;
        harmBtn.disabled = !hs.ready;
        harmBtn.title = hs.ready ? 'Hợp kích' : hs.reason;
        // Đợt UIKIT-INTEGRATE (quyết định 8): ẩn khi chưa có thú đi cùng (không
        // có mục tiêu hợp kích); đã có thú nhưng chưa đủ điều kiện thì vẫn hiện
        // (mờ) để thấy lý do. Chuỗi lý do lấy đúng js/engine.js getHarmonyState.
        var hideHarm = !hs.ready && (hs.reason === 'Chưa có thú đi cùng.' || hs.reason === 'Chưa sẵn sàng.');
        harmBtn.classList.toggle('uikit-pet-hidden', !!hideHarm);
      }
    }
  }

  // ================= ĐỢT M2: MODAL DÙNG CHUNG PHẦN MỞ ĐẦU =================
  // Một khung modal duy nhất (#modau-modal), nội dung dựng bằng DOM theo
  // từng việc: cửa hàng phàm nhân, Hộ Muội, chọn người dùng vật phẩm,
  // chuẩn bị trận, gia viên, hai lời kể. Không giao dịch âm thầm: nút
  // không đủ điều kiện thì mờ + ghi rõ lý do.
  function getModauAPI() {
    return (typeof window !== 'undefined') ? window.GameMoDau : null;
  }
  function modauEngine() {
    return (typeof window !== 'undefined') ? window.GameEngine : null;
  }
  function modauEl(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function modauCount(itemId) {
    return (stateAPI && stateAPI.countItemInBag) ? stateAPI.countItemInBag(player, itemId) : 0;
  }
  function modauSaveAndRefresh() {
    if (stateAPI && stateAPI.savePlayer) stateAPI.savePlayer(player);
    refreshHUD();
  }
  function openModauModal(title) {
    var modal = document.getElementById('modau-modal');
    var titleEl = document.getElementById('modau-modal-title');
    var body = document.getElementById('modau-modal-body');
    if (!modal || !body) return null;
    if (titleEl) titleEl.textContent = title;
    while (body.firstChild) body.removeChild(body.firstChild);
    modal.classList.remove('hidden');
    return body;
  }
  function closeModauModal() {
    var modal = document.getElementById('modau-modal');
    if (modal) modal.classList.add('hidden');
  }
  function modauActionBtn(label, disabled, reason, onClick) {
    var wrap = modauEl('div', 'modau-row');
    var lbl = modauEl('span', 'modau-row-label', label + (disabled && reason ? ' — ' + reason : ''));
    var btn = modauEl('button', 'btn wood modau-btn', 'Chọn');
    btn.type = 'button';
    if (disabled) btn.disabled = true;
    else btn.addEventListener('click', onClick);
    wrap.appendChild(lbl);
    wrap.appendChild(btn);
    return wrap;
  }

  function openModauShop(kind) {
    var api = getModauAPI();
    if (!api || !player) return;
    var st = api.ensureState(player);
    var coins = player.tienDong || 0;
    var body;
    if (kind === 'cho') {
      body = openModauModal('CHỢ CỦI TÂY LƯƠNG');
      if (!body) return;
      var price = api.getWoodPrice(player);
      body.appendChild(modauEl('div', 'modau-line', 'Ngày ' + st.day + ' — giá củi hôm nay: ' + price + ' đồng/bó.'));
      if (st.matam.stage < 1) {
        body.appendChild(modauEl('div', 'modau-note', 'Mã Tam đang ép giá: giá củi bị khóa ở 3 đồng cho tới khi thắng trận với tay chân của hắn.'));
      }
      var wood = modauCount('bo-cui');
      body.appendChild(modauEl('div', 'modau-line', 'Bó Củi trong túi: ' + wood + ' — Tiền đồng: ' + coins + '.'));
      body.appendChild(modauActionBtn('Bán 1 Bó Củi (+' + price + ' đồng)', wood < 1, 'không có củi', function () {
        var r = api.sellWood(player, 1, stateAPI);
        if (r.ok) {
          modauSaveAndRefresh();
          showToast('Bán 1 Bó Củi, nhận ' + r.earned + ' đồng.');
          if (r.advanced) showToast('Nhiệm vụ mới: Mua Bánh Bao');
          openModauShop('cho');
        }
      }));
      body.appendChild(modauActionBtn('Bán tất cả (' + wood + ' bó, +' + (wood * price) + ' đồng)', wood < 1, 'không có củi', function () {
        var r = api.sellWood(player, wood, stateAPI);
        if (r.ok) {
          modauSaveAndRefresh();
          showToast('Bán ' + r.count + ' Bó Củi, nhận ' + r.earned + ' đồng.');
          if (r.advanced) showToast('Nhiệm vụ mới: Mua Bánh Bao');
          openModauShop('cho');
        }
      }));
    } else if (kind === 'banh') {
      body = openModauModal('SẠP BÁNH BAO');
      if (!body) return;
      body.appendChild(modauEl('div', 'modau-line', 'Bánh bao nóng hổi, 2 đồng một cái. Tiền đồng: ' + coins + '.'));
      body.appendChild(modauEl('div', 'modau-note', 'Ăn bánh hồi Khí Huyết; cho Linh Nhi ăn tăng Ăn No.'));
      var pBanh = api.SHOP_ITEMS['banh-bao'].price;
      body.appendChild(modauActionBtn('Mua 1 Bánh Bao (' + pBanh + ' đồng)', coins < pBanh, 'không đủ tiền đồng', function () {
        var r = api.buyItem(player, 'banh-bao', 1, stateAPI);
        if (r.ok) {
          modauSaveAndRefresh();
          showToast('Đã mua 1 Bánh Bao.');
          if (r.advanced) showToast('Nhiệm vụ mới: Cho Linh Nhi Ăn');
          openModauShop('banh');
        } else {
          showToast(r.reason === 'bag_full' ? 'Túi đồ đã đầy.' : 'Không đủ tiền đồng.');
        }
      }));
    } else {
      body = openModauModal('HIỆU THUỐC');
      if (!body) return;
      body.appendChild(modauEl('div', 'modau-line', 'Thuốc cảm, củi sưởi, bẫy săn. Tiền đồng: ' + coins + '.'));
      var items = [
        { id: 'thuoc-cam', note: 'Uống hồi Khí Huyết; cho Linh Nhi tăng Khỏe.' },
        { id: 'cui-suoi', note: 'Chỉ đốt tại miếu để sưởi cho Linh Nhi (tăng Ấm).' },
        { id: 'bay-san', note: 'Đặt trước miếu trong trận giữ miếu: nổ 30 sát thương + chậm 50% trong 2 giây.' }
      ];
      for (var i = 0; i < items.length; i++) {
        (function (it) {
          var shop = api.SHOP_ITEMS[it.id];
          body.appendChild(modauEl('div', 'modau-note', shop.name + ' — ' + it.note));
          body.appendChild(modauActionBtn('Mua 1 ' + shop.name + ' (' + shop.price + ' đồng)', coins < shop.price, 'không đủ tiền đồng', function () {
            var r = api.buyItem(player, it.id, 1, stateAPI);
            if (r.ok) {
              modauSaveAndRefresh();
              showToast('Đã mua 1 ' + shop.name + '.');
              openModauShop('thuoc');
            } else {
              showToast(r.reason === 'bag_full' ? 'Túi đồ đã đầy.' : 'Không đủ tiền đồng.');
            }
          }));
        })(items[i]);
      }
    }
  }

  function openModauHoMuoi() {
    var api = getModauAPI();
    if (!api || !player) return;
    var st = api.ensureState(player);
    var body = openModauModal('HỘ MUỘI — LINH NHI');
    if (!body) return;
    body.appendChild(modauEl('div', 'modau-note', 'Ba chỉ số giảm dần theo thời gian. Không gây chết hay chặn nhiệm vụ — chỉ đổi lời thoại của Linh Nhi và khóa/mở chuyện cô bé kể.'));
    var rows = [
      { key: 'anNo', label: 'Ăn No', color: '#ffb35c' },
      { key: 'am', label: 'Ấm', color: '#ff7a6b' },
      { key: 'khoe', label: 'Khỏe', color: '#55d882' }
    ];
    for (var i = 0; i < rows.length; i++) {
      (function (row) {
        var wrap = modauEl('div', 'modau-bar-row');
        var lbl = modauEl('div', 'modau-bar-label');
        lbl.appendChild(modauEl('span', null, row.label));
        lbl.appendChild(modauEl('span', null, Math.round(st.hoMuoi[row.key]) + '/100'));
        var track = modauEl('div', 'modau-bar-track');
        var fill = modauEl('div', 'modau-bar-fill');
        fill.style.width = (st.hoMuoi[row.key] || 0) + '%';
        fill.style.background = row.color;
        track.appendChild(fill);
        wrap.appendChild(lbl);
        wrap.appendChild(track);
        body.appendChild(wrap);
      })(rows[i]);
    }
    var hm = st.hoMuoi;
    var mileLine;
    if (hm.milestones.m2 && !hm.told.m2) mileLine = 'Linh Nhi muốn kể chuyện chiếc trâm — nói chuyện với cô bé nhé.';
    else if (hm.milestones.m1 && !hm.told.m1) mileLine = 'Linh Nhi muốn kể chuyện nhà — nói chuyện với cô bé nhé.';
    else if (!hm.milestones.m2) mileLine = 'Cột mốc gần nhất: cả ba chỉ số đạt 90 — Linh Nhi sẽ kể chuyện chiếc trâm.';
    else if (!hm.milestones.m1) mileLine = 'Cột mốc gần nhất: cả ba chỉ số đạt 70 — Linh Nhi sẽ kể chuyện nhà.';
    else mileLine = 'Linh Nhi đã kể hết những chuyện cô bé nhớ.';
    body.appendChild(modauEl('div', 'modau-note', mileLine));
    var eng = modauEngine();
    var gives = [
      { id: 'banh-bao', label: 'Cho Bánh Bao (+25 Ăn No)' },
      { id: 'cui-suoi', label: 'Cho Củi Sưởi (+25 Ấm, chỉ tại miếu)' },
      { id: 'thuoc-cam', label: 'Cho Thuốc (+25 Khỏe)' }
    ];
    for (var g = 0; g < gives.length; g++) {
      (function (gv) {
        var n = modauCount(gv.id);
        body.appendChild(modauActionBtn(gv.label + ' (có ' + n + ')', n < 1, 'không có trong túi', function () {
          if (eng && eng.applyModauUse) {
            var r = eng.applyModauUse(gv.id, 'linhnhi');
            if (r && r.msg) showToast(r.msg);
            openModauHoMuoi();
          }
        }));
      })(gives[g]);
    }
  }

  function openModauUseChoice(itemId) {
    var eng = modauEngine();
    var defs = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS : {};
    var name = defs[itemId] ? defs[itemId].name : itemId;
    var body = openModauModal('DÙNG ' + name.toUpperCase());
    if (!body) return;
    body.appendChild(modauEl('div', 'modau-line', 'Dùng ' + name + ' cho ai?'));
    if (itemId === 'cui-suoi') {
      body.appendChild(modauEl('div', 'modau-note', 'Củi Sưởi chỉ đốt tại miếu để sưởi cho Linh Nhi.'));
    }
    body.appendChild(modauActionBtn('Dùng cho mình', false, null, function () {
      closeModauModal();
      if (eng && eng.applyModauUse) {
        var r = eng.applyModauUse(itemId, 'self');
        if (r && r.msg) showToast(r.msg);
      }
      if (typeof renderBagGrid === 'function') renderBagGrid();
    }));
    body.appendChild(modauActionBtn('Cho Linh Nhi', false, null, function () {
      closeModauModal();
      if (eng && eng.applyModauUse) {
        var r2 = eng.applyModauUse(itemId, 'linhnhi');
        if (r2 && r2.msg) showToast(r2.msg);
      }
      if (typeof renderBagGrid === 'function') renderBagGrid();
    }));
  }

  function openModauSiegeStart() {
    var body = openModauModal('ĐÊM OÁN LINH VÂY MIẾU');
    if (!body) return;
    body.appendChild(modauEl('div', 'modau-line', 'Đêm nay oán linh kéo tới vây miếu. Thủ vững vòng trận qua 3 đợt — gục ngã thì đánh lại từ đợt đầu, không mất đồ, không mất tiền.'));
    body.appendChild(modauActionBtn('Đêm nay thủ miếu', false, null, function () {
      closeModauModal();
      var eng = modauEngine();
      if (eng && eng.modauStartSiege) eng.modauStartSiege();
    }));
    body.appendChild(modauActionBtn('Để sau', false, null, function () {
      closeModauModal();
    }));
  }

  function openModauBattlePrep(battleId, canGive) {
    var eng = modauEngine();
    var api = getModauAPI();
    if (battleId === 'matam2' && canGive) {
      var body = openModauModal('CHẶN ĐƯỜNG ĐÒI GÀ');
      if (!body) return;
      body.appendChild(modauEl('div', 'modau-line', 'Tay chân Mã Tam đòi 2 Gà Rừng. Trong túi có đủ gà — giao gà thì khỏi đánh, không giao thì đánh 2 tên.'));
      body.appendChild(modauActionBtn('Giao 2 Gà Rừng', false, null, function () {
        closeModauModal();
        if (eng && eng.modauGiveChickens) {
          var r = eng.modauGiveChickens();
          if (r && !r.ok) showToast('Không giao được gà.');
        }
      }));
      body.appendChild(modauActionBtn('Không giao — đánh!', false, null, function () {
        closeModauModal();
        if (eng && eng.modauShowBattleIntro) eng.modauShowBattleIntro('matam2');
      }));
      return;
    }
    var body4 = openModauModal('TRẬN GIỮ MIẾU');
    if (!body4) return;
    var st = api ? api.ensureState(player) : null;
    var placed = st ? st.trapsPlaced.length : 0;
    var traps = modauCount('bay-san');
    body4.appendChild(modauEl('div', 'modau-line', 'Mã Tam đích thân kéo tới cùng 2 tay chân. Đặt Bẫy Săn trước khi bắt đầu — bẫy nổ khi quái giẫm phải.'));
    body4.appendChild(modauEl('div', 'modau-line', 'Đã đặt: ' + placed + '/3 — Bẫy Săn trong túi: ' + traps + '.'));
    body4.appendChild(modauActionBtn('Đặt 1 Bẫy Săn tại chỗ đứng', traps < 1 || placed >= 3, traps < 1 ? 'không có bẫy (mua ở hiệu thuốc)' : 'đã đặt tối đa 3 bẫy', function () {
      if (eng && eng.modauPlaceTrap) {
        var r = eng.modauPlaceTrap();
        if (r && r.msg) showToast(r.msg);
        openModauBattlePrep('matam4', false);
      }
    }));
    body4.appendChild(modauActionBtn('Bắt đầu trận giữ miếu', false, null, function () {
      closeModauModal();
      if (eng && eng.modauShowBattleIntro) eng.modauShowBattleIntro('matam4');
    }));
  }

  function modauUpgradeReason(reason, need, have) {
    if (reason === 'gate_not_passed') return 'chưa qua đêm oán linh';
    if (reason === 'wrong_tier') return 'chưa tới nấc này';
    if (reason === 'missing_wood') return 'thiếu Bó Củi (' + have + '/' + need + ')';
    if (reason === 'missing_stone') return 'thiếu Đá Nung (' + have + '/' + need + ')';
    if (reason === 'not_enough_coins') return 'thiếu tiền đồng (' + have + '/' + need + ')';
    if (reason === 'not_enough_lt') return 'thiếu Linh Thạch (' + have + '/' + need + ')';
    if (reason === 'realm_too_low') return 'cần Trúc Cơ Sơ Kỳ trở lên';
    return 'chưa đủ điều kiện';
  }

  function openModauGiaVien() {
    var api = getModauAPI();
    var eng = modauEngine();
    if (!api || !player) return;
    var status = api.giaVienStatus(player);
    var body = openModauModal('GIA VIÊN — MIẾU HOANG');
    if (!body) return;
    var tierNames = ['Chưa sửa (miếu hoang)', 'Đã sửa miếu', 'Đã dựng sân thiền'];
    body.appendChild(modauEl('div', 'modau-line', 'Hiện trạng: ' + tierNames[status.tier] + '.'));
    var rank = (stateAPI && stateAPI.getRealmRank) ? stateAPI.getRealmRank(player) : 0;
    var counts = { boCui: modauCount('bo-cui'), daNung: modauCount('da-nung') };
    var c1 = api.canUpgradeGiaVien(player, 1, counts, rank);
    var done1 = status.tier >= 1;
    body.appendChild(modauActionBtn('Sửa miếu: Bó Củi x10 + 30 đồng (mở điểm nghỉ)' + (done1 ? ' — đã làm' : ''), done1 || !c1.ok, done1 ? 'đã sửa miếu' : modauUpgradeReason(c1.reason, c1.need, c1.have), function () {
      if (eng && eng.modauUpgradeGiaVien) {
        var r = eng.modauUpgradeGiaVien(1);
        if (r && !r.ok) showToast('Chưa nâng cấp được: ' + modauUpgradeReason(r.reason, r.need, r.have));
        openModauGiaVien();
      }
    }));
    var c2 = api.canUpgradeGiaVien(player, 2, counts, rank);
    var done2 = status.tier >= 2;
    body.appendChild(modauActionBtn('Dựng sân thiền: Bó Củi x20 + Đá Nung x10 + 200 Linh Thạch (cần Trúc Cơ Sơ Kỳ+)' + (done2 ? ' — đã làm' : ''), done2 || !c2.ok, done2 ? 'đã dựng sân thiền' : modauUpgradeReason(c2.reason, c2.need, c2.have), function () {
      if (eng && eng.modauUpgradeGiaVien) {
        var r2 = eng.modauUpgradeGiaVien(2);
        if (r2 && !r2.ok) showToast('Chưa nâng cấp được: ' + modauUpgradeReason(r2.reason, r2.need, r2.have));
        openModauGiaVien();
      }
    }));
    if (status.tier >= 1) {
      body.appendChild(modauActionBtn('Nghỉ ngơi tại miếu (hồi đầy Khí Huyết + Linh Lực)', false, null, function () {
        if (eng && eng.modauRestAtTemple) eng.modauRestAtTemple();
        closeModauModal();
      }));
    }
    if (status.tier >= 2) {
      body.appendChild(modauEl('div', 'modau-note', 'Thiền định: tới điểm thiền ở sân thiền, thiền 60 giây tích tu vi mỗi đường bằng 5% trần mốc hiện tại, tối đa 30 phút mỗi phiên. Đứng dậy hoặc dính đòn thì dừng, giữ phần đã tích.'));
    }
  }

  function openModauTwoTales(reward) {
    var api = getModauAPI();
    var body = openModauModal('HAI LỜI KỂ');
    if (!body) return;
    body.appendChild(modauEl('div', 'modau-line', 'Lão già bị tố nói:'));
    var q1 = modauEl('div', 'modau-quote', api ? api.FAKE_LAO_GIA_LINES.meet[0] + ' ' + api.FAKE_LAO_GIA_LINES.meet[1] : '');
    body.appendChild(q1);
    body.appendChild(modauEl('div', 'modau-line', 'Chấp Sự nói:'));
    var q2 = modauEl('div', 'modau-quote', api ? api.FAKE_CHAPSU_LINES.join(' ') : '');
    body.appendChild(q2);
    body.appendChild(modauEl('div', 'modau-note', 'Hai lời kể mâu thuẫn nhau. Thưởng giao thư: +' + (reward || 10) + ' Linh Thạch. Quay lại gặp lão già để nghe việc tiếp theo.'));
  }

  function wireModauUI() {
    var closeX = document.getElementById('close-modau-modal');
    if (closeX && !closeX.dataset.wired) {
      closeX.dataset.wired = '1';
      closeX.addEventListener('click', closeModauModal);
    }
    var closeBtn = document.getElementById('btn-close-modau-modal');
    if (closeBtn && !closeBtn.dataset.wired) {
      closeBtn.dataset.wired = '1';
      closeBtn.addEventListener('click', closeModauModal);
    }
    var hmChip = document.getElementById('hud-homuoi-chip');
    if (hmChip && !hmChip.dataset.wired) {
      hmChip.dataset.wired = '1';
      hmChip.addEventListener('click', function (e) {
        e.stopPropagation();
        openModauHoMuoi();
      });
    }
  }

  var UIAPI = {
    init: initUI,
    update: update,
    refreshHUD: refreshHUD,
    openDialogue: openDialogue,
    closeDialogue: closeDialogue,
    showToast: showToast,
    showZoneTitle: showZoneTitle,
    openZoneModal: openZoneModal,
    closeZoneModal: closeZoneModal,
    openTeleportModal: openTeleportModal,
    closeTeleportModal: closeTeleportModal,
    triggerSkillShake: triggerSkillShake,
    // Đợt ƯU TIÊN: dựng lại thanh kỹ năng sau khi chọn/đổi đường tu.
    refreshSkillSlots: refreshSkillSlots,
    updateCharPanelContent: updateCharPanelContent,
    showDeathModal: showDeathModal,
    hideDeathModal: hideDeathModal,
    setDeathSoulStatus: setDeathSoulStatus,
    showSessionSummary: showSessionSummary,
    openSettingsModal: openSettingsModal,
    applyDisplaySettings: applyDisplaySettings,
    setActionMode: setActionMode,
    // ZOOM-PHONE: engine hủy cần gậy khi ngón thứ 2 chạm vào bắt đầu pinch.
    cancelJoystick: joyEnd
  };
  UIAPI.openLinhThu = openLinhThu;
  UIAPI.closeLinhThu = closeLinhThu;
  UIAPI.openSaddlebag = openSaddlebag;
  UIAPI.renderLinhThuPanel = renderLinhThuPanel;
  UIAPI.sortBag = sortBag;
  // Đợt LINHME: Vườn Linh Mễ, Đổi Thức Ăn, Việc Vụ Tông
  UIAPI.openTongMonFarmModal = openTongMonFarmModal;
  UIAPI.closeTongMonFarmModal = closeTongMonFarmModal;
  UIAPI.openFoodExchangeModal = openFoodExchangeModal;
  UIAPI.closeFoodExchangeModal = closeFoodExchangeModal;
  UIAPI.openSectQuestModal = openSectQuestModal;
  UIAPI.closeSectQuestModal = closeSectQuestModal;
  // Đợt LINHME-MAP: Kỹ năng ruộng & thỉnh giáo
  UIAPI.updateFarmSkillBar = updateFarmSkillBar;
  // Đợt DANSKILL-MAP: thanh kỹ năng luyện đan ngoài map (engine gọi khi đổi map)
  UIAPI.updateDanskillBar = updateDanskillBar;
  UIAPI.openFarmSpellLearnModal = openFarmSpellLearnModal;
  UIAPI.closeFarmSpellLearnModal = closeFarmSpellLearnModal;
  UIAPI.openBountyBoardModal = openBountyBoardModal;
  UIAPI.closeBountyBoardModal = closeBountyBoardModal;
  UIAPI.openSectShopModal = openSectShopModal;
  UIAPI.closeSectShopModal = closeSectShopModal;
  // Đợt M2: modal dùng chung phần mở đầu (engine gọi qua GameUI)
  UIAPI.openModauShop = openModauShop;
  UIAPI.openModauHoMuoi = openModauHoMuoi;
  UIAPI.openModauUseChoice = openModauUseChoice;
  UIAPI.openModauSiegeStart = openModauSiegeStart;
  UIAPI.openModauBattlePrep = openModauBattlePrep;
  UIAPI.openModauGiaVien = openModauGiaVien;
  UIAPI.openModauTwoTales = openModauTwoTales;
  UIAPI.closeModauModal = closeModauModal;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = UIAPI;
  }
  if (typeof global !== 'undefined') {
    global.GameUI = UIAPI;
  }
})(typeof window !== 'undefined' ? window : this);
