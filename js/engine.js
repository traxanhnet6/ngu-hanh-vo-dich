/**
 * engine.js — Vòng lặp trò chơi, kết xuất Canvas, chiến đấu thời gian thực,
 * quản lý đa bản đồ, quái vật, kỹ năng, rớt đồ & hiệu ứng hình ảnh (Canvas VFX).
 */
(function (global) {
  'use strict';

  var canvas = null;
  var ctx = null;
  var player = null;
  var mapData = null;
  var stateAPI = null;

  // Đợt N1STATS: ô trang bị có thể là chuỗi id (cũ) hoặc object N1
  // { id, quality, refineLevel, affixes, crafter } — mọi chỗ tra id phải
  // qua hàm này (gương của GameState.equipmentIdOf, tránh phụ thuộc thứ
  // tự nạp module).
  function equipmentIdOf(value) {
    if (!value) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && typeof value.id === 'string') return value.id;
    return null;
  }
  var audioAPI = null;
  var pathfinder = null;
  var combatAPI = null;
  var monstersAPI = null;
  var skillsAPI = null; // Đợt K1: registry kỹ năng (js/skills.js)

  var currentMapId = 'mieu_hoang';
  var isRunning = false;
  var lastFrameTime = 0;
  var lastCombatState = false;
  var onReadyCallback = null;

  var camera = {
    x: 0,
    y: 0,
    scale: 1,
    viewportW: 800,
    viewportH: 600
  };

  var SPEED = 138; // Tốc độ di chuyển người chơi (px/s)
  var INTERACTION_RANGE = 48;

  // Đợt N2 Linh Thú: trạng thái chạy của thú đi cùng (không lưu vào save).
  var petVisual = { x: 0, y: 0, animTime: 0, moving: false, facingLeft: false, init: false };
  var petSkillCds = {}; // hồi chiêu riêng từng chiêu thú, theo tên chiêu
  var harmonyCdLeft = 0;
  var n2AwayGatherDone = false;

  var keysDown = {
    up: false,
    down: false,
    left: false,
    right: false
  };

  var joystickVector = { x: 0, y: 0 };
  function setJoystickVector(vx, vy) {
    joystickVector.x = vx || 0;
    joystickVector.y = vy || 0;
  }

  var currentPath = [];
  var pendingInteraction = null;
  var clickRipple = null;
  var exitChip = { text: '', timer: 0 };
  var stepSoundAccumulator = 0;

  var playerMoving = false;
  var walkAnimTime = 0;
  // Đợt 3 (Note 6): pha đi bộ KHÓA THEO QUÃNG ĐƯỜNG (chuẩn Vô Sắc), không theo thời gian.
  // Chu kỳ bước đi hết 51.2px mặt đất ở tỉ lệ sheet (WALK3-REPORT: cycle ground distance 51px,
  // cadence 5.4 bước/s ở tốc độ 138px/s). Áp cho cả sheet 24 khung lẫn bản 8 khung.
  var WALK_CYCLE_DIST = 51.2;
  var walkDist = 0;
  var lastPX = null;
  var lastPY = null;
  // Đợt SMOOTHMOVE 2026-12-26 (port từ cây nguồn cùng ngày): hướng nhìn
  // LIÊN TỤC (radian) + vector điều khiển được làm mượt theo thời gian.
  // Atlas gốc có 8 hướng × 8 khung đi; renderer nội suy giữa hai hướng kề
  // và hai khung kề nên nhân vật quay qua mọi góc trung gian, không nhảy
  // 45° và không giật từng khung. Thích ứng deploy: vận tốc đất/băng đã
  // mượt sẵn qua MV1 groundVel/slideVel nên smoothMoveVec chỉ giữ vector
  // điều khiển đã làm mượt (đọc qua getSmoothMotion), không lái di chuyển
  // thêm một lớp nữa kẻo ì điều khiển; phần lái thật là độ lớn analog của
  // joystick (nghiêng nhẹ đi chậm) ở khối di chuyển trong update().
  var smoothHeading = null;
  var smoothMoveVec = { x: 0, y: 0 };
  function shortestAngleDelta(from, to) {
    var d = (to - from) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  function updateSmoothHeading(vx, vy, dt) {
    if (!(Math.abs(vx) > 0.0001 || Math.abs(vy) > 0.0001)) return;
    var target = Math.atan2(vy, vx);
    if (smoothHeading === null || !isFinite(smoothHeading)) {
      smoothHeading = target;
      return;
    }
    var k = 1 - Math.exp(-Math.max(0, dt || 0) * 16);
    smoothHeading += shortestAngleDelta(smoothHeading, target) * k;
  }
  // Đợt 3 (Note 8): chất lượng đồ họa do người chơi chọn — 'thap' tắt các hiệu ứng
  // tốn GPU nhất (vũng sáng gradient sau quái, quầng sáng điểm hái, mọi shadowBlur)
  // để máy yếu chạy mượt; 'trung'/'cao' giữ nguyên.
  var currentQuality = 'cao';
  function setQuality(q) {
    currentQuality = (q === 'thap' || q === 'trung' || q === 'cao') ? q : 'cao';
  }
  function qualityShadow(v) {
    return currentQuality === 'thap' ? 0 : v;
  }
  var playerSnareTimer = 0;
  var playerSlowTimer = 0;
  var playerSlowRatio = 0;

  // ============================================================
  // ĐỢT V1 — CHẶNG 0: KHUNG CƠ CHẾ VÙNG DÙNG CHUNG
  // - zoneClock: đồng hồ nhịp vùng (giây), tăng theo dt trong update(),
  //   reset về 0 mỗi lần đổi map (initEngine/switchMap/setCurrentMap).
  //   Mọi cơ chế vùng chặng 1–5 (sương độc, băng nứt, dung nham, bão cát,
  //   kiếm vũ) và nhịp chiêu boss Hỏa (chặng 3) đều đọc cùng đồng hồ này.
  // - Vùng nguy hiểm đọc từ map hiện tại (mapData.zoneHazards, khai trong
  //   js/mapdata.js, mặc định rỗng); hình vùng: circle/polygon/rect.
  // - Telegraph vùng đi qua mảng visualEffects sẵn có, theo đúng mẫu
  //   telegraph_re_troi (~4651): dựng -> hết giờ -> gỡ; vẽ cùng lớp đất.
  //   Chặng 0 chưa gắn hiệu ứng gây hại nào khi telegraph hết giờ — các
  //   chặng sau thêm nhánh xử lý trong updateVisualEffects.
  // - Không đổi số liệu K2/T1/T2/T3, không đổi hệ dẫn đường, không đổi
  //   nhịp độ kiếp.
  // ============================================================
  var zoneClock = 0;
  // PROVISIONAL: bán kính an toàn quanh điểm móc (khớp V1_SAFE_RADIUS trong
  // mapdata.js) — hồ sơ 01 không cho số, chờ Bui phán.
  var ZONE_SAFE_RADIUS = 150;
  // Luật trình diễn (Quy trình Boss): mọi telegraph ≥700ms trước khi gây hại.
  var ZONE_TELEGRAPH_MIN_DURATION = 0.7;

  /** Tiến đồng hồ nhịp vùng theo dt (gọi trong update chính). */
  function updateZoneClock(dt) {
    if (typeof dt === 'number' && isFinite(dt) && dt > 0) zoneClock += dt;
  }

  /** Lấy holder mapdata (trình duyệt: window.GameMapData; Node: require). */
  function getMapDataHolder() {
    if (typeof window !== 'undefined' && window.GameMapData) return window.GameMapData;
    if (typeof require !== 'undefined') {
      try { return require('./mapdata.js'); } catch (e) { return null; }
    }
    return null;
  }

  /** Danh sách vùng nguy hiểm của map hiện tại (mặc định rỗng ở chặng 0). */
  function getZoneHazardsForCurrentMap() {
    if (mapData && Array.isArray(mapData.zoneHazards)) return mapData.zoneHazards;
    return [];
  }

  /** Điểm (x, y) có nằm trong hình shape không (ủy quyền cho mapdata.js). */
  function zonePointInShape(x, y, shape) {
    var holder = getMapDataHolder();
    if (holder && typeof holder.zonePointInShape === 'function') {
      return holder.zonePointInShape(x, y, shape);
    }
    return false;
  }

  /** Các hazard của map hiện tại đang chứa điểm (x, y). */
  function zoneHazardsAt(x, y) {
    var list = getZoneHazardsForCurrentMap();
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var hz = list[i];
      // Đợt V1 chặng 1: hazard đổi vị trí theo chu kỳ (trũng sương độc) thì
      // kiểm theo HÌNH ĐANG HOẠT ĐỘNG, không phải hình khai báo đầu tiên.
      if (hz && zonePointInShape(x, y, getHazardActiveShape(hz))) out.push(hz);
    }
    return out;
  }

  /** Người chơi có đang đứng trong một vùng nguy hiểm không (theo hazardId nếu có). */
  function isPlayerInZoneHazard(hazardId) {
    if (!player) return false;
    var list = zoneHazardsAt(player.x, player.y);
    if (!hazardId) return list.length > 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === hazardId) return true;
    }
    return false;
  }

  /**
   * Xếp một telegraph vùng vào hàng đợi visualEffects dùng chung.
   * opts: { x, y, radius, shape, duration, color, label, hazardId }.
   * duration < 0.7s được nâng lên 0.7s theo luật telegraph ≥700ms.
   * Trả về entry đã xếp (để test/chặng sau theo dõi).
   */
  function queueZoneTelegraph(opts) {
    opts = opts || {};
    var duration = (typeof opts.duration === 'number' && isFinite(opts.duration))
      ? opts.duration : ZONE_TELEGRAPH_MIN_DURATION;
    if (duration < ZONE_TELEGRAPH_MIN_DURATION) duration = ZONE_TELEGRAPH_MIN_DURATION;
    var entry = {
      type: 'telegraph_zone',
      x: opts.x || 0,
      y: opts.y || 0,
      radius: opts.radius || 0,
      shape: opts.shape || null,
      timer: duration,
      duration: duration,
      color: opts.color || null,
      label: opts.label || '',
      hazardId: opts.hazardId || null
    };
    visualEffects.push(entry);
    return entry;
  }

  /** Các telegraph vùng đang chờ trong hàng đợi visualEffects. */
  function getZoneTelegraphs() {
    var out = [];
    for (var i = 0; i < visualEffects.length; i++) {
      if (visualEffects[i].type === 'telegraph_zone') out.push(visualEffects[i]);
    }
    return out;
  }

  // ============================================================
  // ĐỢT V1 — CHẶNG 1: RỪNG ĐỘC — ĐỘC SƯƠNG + HOA GIẢI ĐỘC (hồ sơ 01 §1)
  // - Trũng sương độc: hazard kind 'poison_fog' khai trong mapdata.js, một
  //   hazard với nhiều vị trí luân phiên theo zoneClock (chu kỳ cycleSec).
  // - Đứng trong trũng (không kháng độc) thì tích tầng độc mỗi nhịp tick;
  //   mỗi tầng gây sát thương theo tick; ra khỏi trũng thì tầng rụng dần.
  // - Kháng độc: player.v1.poisonResistUntil (mốc giây performance.now()/1000,
  //   cùng đồng hồ với harvestReadyTimes) — trong thời gian kháng thì không
  //   tích tầng, không chịu tick. Hoa Giải Độc dùng qua useItem: xóa sạch
  //   tầng độc + đặt kháng độc POISON_RESIST_DURATION giây.
  // - Quái hệ Mộc miễn nhiễm độc (isMonsterImmuneToPoison). Phần "quái mạnh
  //   lên trong sương" hồ sơ không cho số nên ngoài phạm vi đợt này (ghi
  //   trong PROGRESS.md/báo cáo, chờ Bui phán).
  // - Chỉ thị hình ảnh: entry type 'poison_fog' duy trì trong visualEffects
  //   (vẽ cùng lớp đất, nhánh vẽ trong render), không sinh ảnh raster mới.
  // - updatePoison(dt, p) nhận người chơi tường minh (mặc định player của
  //   module) để test Node gọi trực tiếp được mà không cần lái update().
  // ============================================================
  // PROVISIONAL (hồ sơ 01 không cho số, chờ Bui phán):
  var POISON_TICK_INTERVAL = 1.0;       // nhịp tick độc (giây)
  var POISON_DMG_PER_STACK = 2;         // máu trừ mỗi tick trên mỗi tầng độc
  var POISON_MAX_STACKS = 10;           // trần tầng độc
  var POISON_STACK_DECAY_INTERVAL = 3.0; // ngoài sương: rụng 1 tầng mỗi 3 giây
  var POISON_RESIST_DURATION = 60;      // kháng độc sau khi dùng Hoa Giải Độc (giây)
  var POISON_REGEN_SLOW_PER_STACK = 0.1; // mỗi tầng độc giảm 10% tốc độ hồi máu ngoài giao tranh
  var poisonTickTimer = 0;
  var poisonDecayTimer = 0;
  var poisonFogIndex = -1; // vị trí trũng đang hoạt động (theo zoneClock), -1 = chưa khởi tạo

  /** Hình đang hoạt động của một hazard (trũng sương đổi vị trí theo zoneClock). */
  function getHazardActiveShape(hz) {
    if (!hz) return null;
    if (hz.kind === 'poison_fog' && Array.isArray(hz.positions) && hz.positions.length > 0) {
      var cycle = (typeof hz.cycleSec === 'number' && hz.cycleSec > 0) ? hz.cycleSec : 180;
      var idx = Math.floor(zoneClock / cycle) % hz.positions.length;
      if (idx < 0) idx = 0;
      return hz.positions[idx];
    }
    return hz.shape || hz;
  }

  /** Chỉ số vị trí trũng sương đang hoạt động (-1 nếu không phải trũng sương). */
  function getPoisonFogActiveIndex(hz) {
    if (!hz || hz.kind !== 'poison_fog' || !Array.isArray(hz.positions) || hz.positions.length === 0) return -1;
    var cycle = (typeof hz.cycleSec === 'number' && hz.cycleSec > 0) ? hz.cycleSec : 180;
    var idx = Math.floor(zoneClock / cycle) % hz.positions.length;
    return idx < 0 ? 0 : idx;
  }

  /** Trũng sương độc của map hiện tại (null nếu map không có). */
  function getActivePoisonFogHazard() {
    var list = getZoneHazardsForCurrentMap();
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].kind === 'poison_fog') return list[i];
    }
    return null;
  }

  /** Entry 'poison_fog' đang duy trì trong visualEffects (null nếu chưa có). */
  function getPoisonFogFx() {
    for (var i = 0; i < visualEffects.length; i++) {
      if (visualEffects[i].type === 'poison_fog') return visualEffects[i];
    }
    return null;
  }

  /**
   * Duy trì chỉ thị hình ảnh trũng sương: giữ đúng một entry 'poison_fog'
   * trong visualEffects khi map hiện tại có trũng sương, gỡ khi không còn.
   * Entry được làm mới vị trí/bán kính theo trũng đang hoạt động và timer
   * luôn đặt lại 1.0 giây để updateVisualEffects không gỡ giữa hai khung.
   */
  function maintainPoisonFogFx() {
    var fog = getActivePoisonFogHazard();
    var shape = fog ? getHazardActiveShape(fog) : null;
    var fx = getPoisonFogFx();
    if (!fog || !shape || shape.kind !== 'circle') {
      if (fx) {
        var at = visualEffects.indexOf(fx);
        if (at >= 0) visualEffects.splice(at, 1);
      }
      return;
    }
    if (fx) {
      fx.x = shape.cx;
      fx.y = shape.cy;
      fx.radius = shape.r;
      fx.shape = shape;
      fx.timer = 1.0;
      return;
    }
    visualEffects.push({
      type: 'poison_fog',
      x: shape.cx,
      y: shape.cy,
      radius: shape.r,
      shape: shape,
      timer: 1.0,
      duration: 1.0,
      color: 'rgba(120, 220, 90, 0.55)',
      hazardId: fog.id || null,
      seed: Math.random() * 10
    });
  }

  /** Người chơi có đang kháng độc không (mốc giây performance.now()/1000). */
  function isPlayerPoisonResistant(p) {
    var pl = p || player;
    if (!pl || !pl.v1) return false;
    var nowSec = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0;
    return (pl.v1.poisonResistUntil || 0) > nowSec;
  }

  /** Quái có miễn nhiễm độc không — hệ Mộc miễn nhiễm (hồ sơ 01 §1). */
  function isMonsterImmuneToPoison(m) {
    if (!m) return false;
    var elem = m.element || m.tuViElement || null;
    return elem === 'moc';
  }

  /** Hệ số hồi máu còn lại khi đang trúng độc (1 = hồi bình thường, 0 = không hồi). */
  function poisonRegenMultiplier(p) {
    var pl = p || player;
    if (!pl || !pl.v1) return 1;
    var stacks = pl.v1.poisonStacks || 0;
    if (stacks <= 0) return 1;
    return Math.max(0, 1 - POISON_REGEN_SLOW_PER_STACK * stacks);
  }

  /**
   * Dùng Hoa Giải Độc lên người chơi p: xóa sạch tầng độc + đặt kháng độc
   * trong POISON_RESIST_DURATION giây. Không trừ vật phẩm trong túi (useItem
   * lo phần đó). Trả về { ok, resistUntil }.
   */
  function applyAntidoteFlower(p, nowSec) {
    var pl = p || player;
    if (!pl) return { ok: false };
    if (!pl.v1) pl.v1 = { poisonStacks: 0, poisonResistUntil: 0, unlockedZones: {} };
    var now = (typeof nowSec === 'number' && isFinite(nowSec)) ? nowSec : ((typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0);
    pl.v1.poisonStacks = 0;
    pl.v1.poisonResistUntil = now + POISON_RESIST_DURATION;
    poisonTickTimer = 0;
    poisonDecayTimer = 0;
    return { ok: true, resistUntil: pl.v1.poisonResistUntil };
  }

  /**
   * Cập nhật cơ chế độc sương Rừng Độc theo dt. Gọi trong update chính, ngay
   * sau updateZoneClock. p mặc định là player của module.
   */
  function updatePoison(dt, p) {
    var pl = p || player;
    if (!pl || !mapData) return;
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) return;

    // Chỉ thị hình ảnh trũng sương luôn duy trì theo map hiện tại.
    maintainPoisonFogFx();

    // Trũng đổi vị trí theo chu kỳ -> báo một dòng chữ bay tại trũng mới.
    var fog = getActivePoisonFogHazard();
    if (fog) {
      var idx = getPoisonFogActiveIndex(fog);
      if (poisonFogIndex !== -1 && idx !== poisonFogIndex) {
        var newShape = getHazardActiveShape(fog);
        if (newShape && newShape.kind === 'circle') {
          spawnFloatingText('Sương độc tụ lại nơi này!', newShape.cx, newShape.cy - 40, '#b6ff7a');
        }
      }
      poisonFogIndex = idx;
    } else {
      poisonFogIndex = -1;
    }

    if (!pl.v1) pl.v1 = { poisonStacks: 0, poisonResistUntil: 0, unlockedZones: {} };
    if (pl.hp <= 0) return; // đã gục — không tích thêm độc

    var resistant = isPlayerPoisonResistant(pl);
    var inFog = false;
    if (!resistant) {
      var here = zoneHazardsAt(pl.x, pl.y);
      for (var i = 0; i < here.length; i++) {
        if (here[i].kind === 'poison_fog') { inFog = true; break; }
      }
    }

    if (inFog && !p2bBlocksDamage()) {
      poisonDecayTimer = 0;
      poisonTickTimer += dt;
      if (poisonTickTimer >= POISON_TICK_INTERVAL) {
        poisonTickTimer -= POISON_TICK_INTERVAL;
        pl.v1.poisonStacks = Math.min(POISON_MAX_STACKS, (pl.v1.poisonStacks || 0) + 1);
        var dmg = pl.v1.poisonStacks * POISON_DMG_PER_STACK;
        pl.hp = Math.max(0, (pl.hp || 0) - dmg);
        lastCombatTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
        spawnDamageNumber(pl.x, pl.y - 45, dmg, 'moc', false);
        spawnFloatingText('Trúng độc (' + pl.v1.poisonStacks + ' tầng)', pl.x, pl.y - 70, '#b6ff7a');
        if (audioAPI && audioAPI.playPoisonTick) audioAPI.playPoisonTick();
        // Chỉ gọi xử lý gục khi người chơi bị tick chính là player của module
        // (trình duyệt thật); test Node truyền người chơi giả thì chỉ trừ máu.
        if (pl.hp <= 0 && pl === player) handlePlayerDeath();
      }
    } else {
      poisonTickTimer = 0;
      if ((pl.v1.poisonStacks || 0) > 0) {
        poisonDecayTimer += dt;
        if (poisonDecayTimer >= POISON_STACK_DECAY_INTERVAL) {
          poisonDecayTimer -= POISON_STACK_DECAY_INTERVAL;
          pl.v1.poisonStacks = Math.max(0, pl.v1.poisonStacks - 1);
        }
      } else {
        poisonDecayTimer = 0;
      }
    }
  }

  // ============================================================
  // ĐỢT V1 — CHẶNG 2: HỒ BĂNG — BĂNG TRƯỢT + BĂNG NỨT (hồ sơ 01 §2)
  // - Mặt băng trơn: hazard kind 'ice_sheet' khai trong mapdata.js (hình
  //   chữ nhật giữa hồ). Trên băng, vận tốc người chơi không đặt ngay theo
  //   phím như đất thường mà tiến dần tới hướng điều khiển (gia tốc
  //   ICE_ACCEL); thả phím thì trượt tiếp theo quán tính, giảm dần theo
  //   ma sát ICE_FRICTION. Chỉ áp cho điều khiển trực tiếp (WASD/joystick);
  //   đường đi tự động (click A*/dẫn đường) giữ nguyên đi chính xác từng
  //   điểm mốc để không phá HOBANGFIX — khi có đường đi thì slideVel về 0.
  //   Trượt khỏi mép băng sang bãi tuyết thì dừng ngay (tuyết bám).
  // - Ô băng nứt: hazard kind 'ice_crack' (tròn r=70) khai trong mapdata.js.
  //   Đứng trên ô thì tích thời gian đứng: 2s -> nứt nhẹ (cấp 1), 4s ->
  //   nứt sâu (cấp 2) + telegraph vùng 2.0s (≥0.7s theo luật) báo sắp vỡ,
  //   6s -> vỡ: trừ máu nước lạnh + đẩy về bờ gần nhất (shore trong dữ
  //   liệu hazard mặt băng, mặc định spawn của map). Rời ô thì vết nứt
  //   "nguội" dần (hồi một nửa tốc độ tích). Ô vỡ tái tạo sau 20s; đứng
  //   trên lỗ đã vỡ thì rơi lại (cách nhau tối thiểu 3s).
  // - Quái bản địa di chuyển trên băng không bị trượt (hồ sơ 01 §2): quái
  //   không dùng khối di chuyển người chơi nên không cần mã riêng — ghi
  //   rõ để khỏi cài thừa. Boss dậm nứt băng theo nhịp (hồ sơ §2) CHƯA
  //   làm ở chặng này — để chặng sau cùng nhịp boss.
  // - KHÔNG LÀM: "vào Hồ Băng không Băng Phù thì trừ máu vì rét" — điểm
  //   chờ Bui phán (v1-plan §6.1), đội không tự quyết.
  // - Trạng thái nứt/trượt là trạng thái phiên (module), không lưu save:
  //   đổi map thì reset; save cũ nạp an toàn, không cần trường v1 mới.
  // - Chỉ thị hình ảnh: entry 'ice_sheet' + một entry 'ice_crack' mỗi ô
  //   trong visualEffects (vẽ cùng lớp đất như trũng sương, không sinh
  //   ảnh raster mới).
  // - updateIce(dt, p) nhận người chơi tường minh (mặc định player của
  //   module) để test Node gọi trực tiếp được như updatePoison.
  // ============================================================
  // PROVISIONAL (hồ sơ 01 không cho số, chờ Bui phán):
  var ICE_ACCEL = 3.0;             // tốc độ vận tốc tiến tới hướng điều khiển trên băng (1/giây)
  var ICE_FRICTION = 1.2;          // ma sát trượt sau khi thả phím (1/giây); quãng trượt ở 138px/s ≈ 115px
  var ICE_CRACK_STAGE1_SEC = 2.0;  // đứng 2s -> nứt nhẹ (cấp 1)
  var ICE_CRACK_STAGE2_SEC = 4.0;  // đứng 4s -> nứt sâu (cấp 2) + telegraph
  var ICE_CRACK_BREAK_SEC = 6.0;   // đứng 6s -> vỡ
  var ICE_CRACK_REGEN_SEC = 20.0;  // ô vỡ tái tạo sau 20 giây
  var ICE_FALL_DMG = 15;           // máu trừ khi rơi xuống nước lạnh
  var ICE_FALL_COOLDOWN_SEC = 3.0; // thời gian chờ tối thiểu giữa 2 lần rơi
  var ICE_SLIDE_SOUND_INTERVAL = 0.5; // nhịp phát tiếng trượt khi đang trượt (giây)
  var slideVel = { x: 0, y: 0 };   // vận tốc trượt hiện tại của người chơi (px/s)
  // MV1 (parent bổ sung): làm mượt di chuyển nhân vật trên đất thường.
  // PROVISIONAL (chờ Bui phán cảm giác): tăng tốc 14/s (đạt ~75% tốc độ sau
  // 0.1s, vẫn nhạy tay), ma sát thả phím 18/s (dừng hẳn trong ~0.15s, không
  // trượt dài như băng). Không đổi SPEED, không đổi computeSlideVelocity
  // (hợp đồng test V1 chặng 2 giữ nguyên).
  var GROUND_ACCEL = 14.0;
  var GROUND_FRICTION = 18.0;
  var GROUND_STOP = 4.0;           // dưới 4px/s thì dừng hẳn
  var groundVel = { x: 0, y: 0 };  // vận tốc đất thường hiện tại (px/s)
  var iceCrack = {};               // trạng thái từng ô nứt: { standTime, brokenUntil, telegraphQueued, stage }
  var iceMapId = null;             // map của trạng thái nứt/trượt đang giữ (đổi map -> reset)
  var lastIceFallClock = -100;     // zoneClock lúc rơi lần gần nhất
  var iceSlideSoundTimer = 0;      // nhịp phát tiếng trượt

  /** Hazard mặt băng của map hiện tại (null nếu map không có). */
  function getIceSheetHazard() {
    var list = getZoneHazardsForCurrentMap();
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].kind === 'ice_sheet') return list[i];
    }
    return null;
  }

  /** Điểm (x, y) có đang trên mặt băng không. */
  function isPointOnIce(x, y) {
    var sheet = getIceSheetHazard();
    if (!sheet) return false;
    return zonePointInShape(x, y, getHazardActiveShape(sheet));
  }

  /** Người chơi có đang đứng trên mặt băng không. */
  function isPlayerOnIce(p) {
    var pl = p || player;
    if (!pl) return false;
    return isPointOnIce(pl.x, pl.y);
  }

  /** Các ô băng nứt của map hiện tại. */
  function getIceCrackTiles() {
    var list = getZoneHazardsForCurrentMap();
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].kind === 'ice_crack') out.push(list[i]);
    }
    return out;
  }

  /** Trạng thái của một ô nứt (tạo mới nếu chưa có). */
  function getIceCrackState(tileId) {
    if (!iceCrack[tileId]) {
      iceCrack[tileId] = { standTime: 0, brokenUntil: -1, telegraphQueued: false, stage: 0 };
    }
    return iceCrack[tileId];
  }

  /** Cấp nứt của một ô theo thời gian đứng + trạng thái vỡ (0 nguyên, 1 nứt nhẹ, 2 nứt sâu, 3 vỡ). */
  function iceCrackStageOf(st) {
    if (!st) return 0;
    if (st.brokenUntil >= 0 && zoneClock < st.brokenUntil) return 3;
    if (st.standTime >= ICE_CRACK_BREAK_SEC) return 3;
    if (st.standTime >= ICE_CRACK_STAGE2_SEC) return 2;
    if (st.standTime >= ICE_CRACK_STAGE1_SEC) return 1;
    return 0;
  }

  /** Bờ gần nhất để đẩy người chơi về khi rơi (điểm shore trong dữ liệu mặt băng, mặc định spawn của map). */
  function nearestShore(x, y) {
    var sheet = getIceSheetHazard();
    var pts = (sheet && Array.isArray(sheet.shore) && sheet.shore.length > 0) ? sheet.shore : null;
    if (!pts) {
      if (mapData && mapData.spawn) return { x: mapData.spawn.x, y: mapData.spawn.y };
      return { x: x, y: y };
    }
    var best = pts[0];
    var bd = Math.hypot(x - pts[0].x, y - pts[0].y);
    for (var i = 1; i < pts.length; i++) {
      var d = Math.hypot(x - pts[i].x, y - pts[i].y);
      if (d < bd) { bd = d; best = pts[i]; }
    }
    return { x: best.x, y: best.y };
  }

  /**
   * Tính vận tốc mới sau một bước dt (hàm thuần theo vận tốc hiện tại trong
   * slideVel — test Node đặt vận tốc qua Engine.ice.setVelocity rồi gọi).
   * - Trên đất thường (onIce=false): vận tốc = đúng hướng điều khiển x tốc
   *   độ, thả phím thì dừng ngay (hành vi cũ, không trượt).
   * - Trên băng: tiến dần tới vận tốc mục tiêu theo ICE_ACCEL; thả phím
   *   thì giảm theo ma sát ICE_FRICTION (hàm mũ), dưới 1px/s thì dừng hẳn.
   */
  function computeSlideVelocity(dt, inputX, inputY, onIce, speed) {
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) {
      return { x: slideVel.x, y: slideVel.y };
    }
    if (!onIce) {
      if (inputX === 0 && inputY === 0) return { x: 0, y: 0 };
      return { x: inputX * speed, y: inputY * speed };
    }
    var out = { x: slideVel.x, y: slideVel.y };
    if (inputX !== 0 || inputY !== 0) {
      var k = 1 - Math.exp(-ICE_ACCEL * dt);
      out.x += (inputX * speed - out.x) * k;
      out.y += (inputY * speed - out.y) * k;
    } else {
      var d = Math.exp(-ICE_FRICTION * dt);
      out.x *= d;
      out.y *= d;
      if (Math.hypot(out.x, out.y) < 1) { out.x = 0; out.y = 0; }
    }
    return out;
  }

  /**
   * MV1 (parent bổ sung): vận tốc đất thường sau một bước dt, theo cùng mẫu
   * hàm thuần của computeSlideVelocity (test Node đặt vận tốc qua
   * Engine.mv1.setVelocity rồi gọi).
   * - Có điều khiển: tiến dần tới hướng điều khiển x tốc độ theo GROUND_ACCEL.
   * - Thả phím: giảm theo ma sát GROUND_FRICTION, dưới GROUND_STOP thì dừng.
   * - Tốc độ không bao giờ vượt speed (tiến tới mục tiêu theo hàm mũ).
   */
  function computeGroundVelocity(dt, inputX, inputY, speed) {
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) {
      return { x: groundVel.x, y: groundVel.y };
    }
    var out = { x: groundVel.x, y: groundVel.y };
    if (inputX !== 0 || inputY !== 0) {
      var k = 1 - Math.exp(-GROUND_ACCEL * dt);
      out.x += (inputX * speed - out.x) * k;
      out.y += (inputY * speed - out.y) * k;
    } else {
      var d = Math.exp(-GROUND_FRICTION * dt);
      out.x *= d;
      out.y *= d;
      if (Math.hypot(out.x, out.y) < GROUND_STOP) { out.x = 0; out.y = 0; }
    }
    return out;
  }

  /**
   * Rơi xuống nước lạnh khi ô băng vỡ (hoặc đứng trên lỗ đã vỡ): trừ máu,
   * đẩy về bờ gần nhất, dừng trượt, hủy đường đi. Trả về sát thương đã trừ.
   */
  function doIceFall(pl, tile) {
    if (pl === player && p2bBlocksDamage()) return 0;
    var dmg = ICE_FALL_DMG;
    pl.hp = Math.max(0, (pl.hp || 0) - dmg);
    lastCombatTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
    spawnDamageNumber(pl.x, pl.y - 45, dmg, 'thuy', false);
    spawnFloatingText('Rơi xuống nước lạnh!', pl.x, pl.y - 70, '#9fdcff');
    var shore = nearestShore(pl.x, pl.y);
    pl.x = shore.x;
    pl.y = shore.y;
    slideVel.x = 0;
    slideVel.y = 0;
    currentPath = [];
    lastIceFallClock = zoneClock;
    if (audioAPI && audioAPI.playIceBreak) audioAPI.playIceBreak();
    // Chỉ gọi xử lý gục khi người chơi bị rơi chính là player của module
    // (trình duyệt thật); test Node truyền người chơi giả thì chỉ trừ máu.
    if (pl.hp <= 0 && pl === player) handlePlayerDeath();
    return dmg;
  }

  /** Entry 'ice_sheet' đang duy trì trong visualEffects (null nếu chưa có). */
  function getIceSheetFx() {
    for (var i = 0; i < visualEffects.length; i++) {
      if (visualEffects[i].type === 'ice_sheet') return visualEffects[i];
    }
    return null;
  }

  /** Entry 'ice_crack' của một ô nứt (null nếu chưa có). */
  function getIceCrackFx(tileId) {
    for (var i = 0; i < visualEffects.length; i++) {
      if (visualEffects[i].type === 'ice_crack' && visualEffects[i].tileId === tileId) return visualEffects[i];
    }
    return null;
  }

  /**
   * Duy trì chỉ thị hình ảnh mặt băng + ô nứt: giữ đúng một entry
   * 'ice_sheet' và một entry 'ice_crack' mỗi ô trong visualEffects khi ở
   * Hồ Băng, gỡ khi sang map khác. Entry làm mới vị trí/cấp nứt theo trạng
   * thái hiện tại và timer luôn đặt lại 1.0 giây để updateVisualEffects
   * không gỡ giữa hai khung.
   */
  function maintainIceFx() {
    var sheet = getIceSheetHazard();
    var sheetFx = getIceSheetFx();
    if (!sheet || !sheet.shape || sheet.shape.kind !== 'rect') {
      if (sheetFx) {
        var at = visualEffects.indexOf(sheetFx);
        if (at >= 0) visualEffects.splice(at, 1);
      }
      for (var r = visualEffects.length - 1; r >= 0; r--) {
        if (visualEffects[r].type === 'ice_crack') visualEffects.splice(r, 1);
      }
      return;
    }
    var scx = sheet.shape.x + sheet.shape.w / 2;
    var scy = sheet.shape.y + sheet.shape.h / 2;
    if (sheetFx) {
      sheetFx.x = scx;
      sheetFx.y = scy;
      sheetFx.w = sheet.shape.w;
      sheetFx.h = sheet.shape.h;
      sheetFx.shape = sheet.shape;
      sheetFx.timer = 1.0;
    } else {
      visualEffects.push({
        type: 'ice_sheet',
        x: scx,
        y: scy,
        w: sheet.shape.w,
        h: sheet.shape.h,
        shape: sheet.shape,
        timer: 1.0,
        duration: 1.0,
        color: 'rgba(170, 225, 255, 0.5)',
        hazardId: sheet.id || null,
        seed: Math.random() * 10
      });
    }
    var tiles = getIceCrackTiles();
    var wanted = {};
    for (var t = 0; t < tiles.length; t++) {
      var tile = tiles[t];
      wanted[tile.id] = true;
      var st = getIceCrackState(tile.id);
      var fx = getIceCrackFx(tile.id);
      var stage = iceCrackStageOf(st);
      if (fx) {
        fx.x = tile.shape.cx;
        fx.y = tile.shape.cy;
        fx.radius = tile.shape.r;
        fx.shape = tile.shape;
        fx.stage = stage;
        fx.timer = 1.0;
      } else {
        visualEffects.push({
          type: 'ice_crack',
          tileId: tile.id,
          x: tile.shape.cx,
          y: tile.shape.cy,
          radius: tile.shape.r,
          shape: tile.shape,
          stage: stage,
          timer: 1.0,
          duration: 1.0,
          color: 'rgba(150, 220, 255, 0.9)',
          hazardId: tile.id,
          seed: (t + 1) * 1.7
        });
      }
    }
    for (var c = visualEffects.length - 1; c >= 0; c--) {
      if (visualEffects[c].type === 'ice_crack' && !wanted[visualEffects[c].tileId]) {
        visualEffects.splice(c, 1);
      }
    }
  }

  /**
   * Cập nhật cơ chế băng Hồ Băng theo dt. Gọi trong update chính, ngay sau
   * updatePoison. p mặc định là player của module.
   */
  function updateIce(dt, p) {
    var pl = p || player;
    if (!pl || !mapData) return;
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) return;

    // Đổi map -> trạng thái nứt/trượt của map cũ không mang sang.
    if (iceMapId !== currentMapId) {
      iceCrack = {};
      slideVel.x = 0;
      slideVel.y = 0;
      lastIceFallClock = -100;
      iceMapId = currentMapId;
    }

    // Chỉ thị hình ảnh mặt băng + ô nứt luôn duy trì theo map hiện tại.
    maintainIceFx();

    // Đã gục — dừng trượt, không tích thêm nứt.
    if (pl.hp <= 0) {
      slideVel.x = 0;
      slideVel.y = 0;
      return;
    }

    var tiles = getIceCrackTiles();
    if (tiles.length === 0) return;

    // Ô băng người chơi đang đứng (nếu có).
    var stoodTile = null;
    var here = zoneHazardsAt(pl.x, pl.y);
    for (var i = 0; i < here.length; i++) {
      if (here[i].kind === 'ice_crack') { stoodTile = here[i]; break; }
    }

    for (var t = 0; t < tiles.length; t++) {
      var tile = tiles[t];
      var st = getIceCrackState(tile.id);
      var prevStage = iceCrackStageOf(st);
      // Tái tạo: hết thời gian vỡ thì ô về nguyên trạng.
      if (st.brokenUntil >= 0 && zoneClock >= st.brokenUntil) {
        st.standTime = 0;
        st.brokenUntil = -1;
        st.telegraphQueued = false;
      }
      var broken = st.brokenUntil >= 0 && zoneClock < st.brokenUntil;
      if (stoodTile && stoodTile.id === tile.id) {
        if (broken) {
          // Đứng trên lỗ băng đã vỡ: rơi lại nếu hết thời gian chờ giữa 2 lần rơi.
          if (zoneClock - lastIceFallClock >= ICE_FALL_COOLDOWN_SEC) {
            doIceFall(pl, tile);
          }
        } else {
          st.standTime += dt;
        }
      } else if (!broken) {
        // Rời ô: vết nứt "nguội" dần (hồi một nửa tốc độ tích).
        st.standTime = Math.max(0, st.standTime - dt * 0.5);
      }
      var stage = iceCrackStageOf(st);
      st.stage = stage;
      if (stage === 2 && prevStage < 2 && !st.telegraphQueued) {
        // Telegraph báo sắp vỡ: thời lượng = thời gian còn lại tới lúc vỡ
        // (2.0s, ≥0.7s theo luật) — queueZoneTelegraph tự nâng nếu dưới 0.7s.
        queueZoneTelegraph({
          x: tile.shape.cx, y: tile.shape.cy, radius: tile.shape.r, shape: tile.shape,
          duration: ICE_CRACK_BREAK_SEC - ICE_CRACK_STAGE2_SEC,
          color: 'rgba(150, 220, 255, 0.9)', label: 'Băng nứt!', hazardId: tile.id
        });
        st.telegraphQueued = true;
        if (audioAPI && audioAPI.playIceCrack) audioAPI.playIceCrack();
      } else if (stage === 1 && prevStage < 1) {
        if (audioAPI && audioAPI.playIceCrack) audioAPI.playIceCrack();
      }
      if (stage < 2) st.telegraphQueued = false;
      if (stage === 3 && prevStage < 3 && !broken) {
        // Vỡ do đứng đủ lâu (không phải lỗ đã vỡ từ trước): khóa ô tới lúc tái tạo.
        st.brokenUntil = zoneClock + ICE_CRACK_REGEN_SEC;
        st.stage = 3;
        doIceFall(pl, tile);
      }
    }
    // Làm mới lại chỉ thị hình ảnh sau khi trạng thái nứt đổi trong khung
    // này (không thì cấp nứt trên entry chậm một khung so với trạng thái).
    maintainIceFx();
  }

  // ============================================================
  // ĐỢT V1 — CHẶNG 3: MỎ LỬA — DUNG NHAM THEO NHỊP, ĐỒNG HỒ CHUNG
  // VỚI BOSS HỎA (hồ sơ 01 §3)
  // - Họng phun dung nham: hazard kind 'lava_vent' (tròn r=80) khai trong
  //   mapdata.js (4 họng ở sân mỏ). Phun theo NHỊP CHUNG với boss Hỏa:
  //   chu kỳ 8.0 giây = boss_xich_diem_viem_quan.bossSkill.interval, nhịp
  //   phun tại zoneClock = firstDelay + k*interval (5.0, 13.0, 21.0, ...)
  //   — đúng nhịp tung chiêu Cột Dung Nham của boss (hồ sơ 01 §3: "boss
  //   dùng chính nhịp này làm mốc tung chiêu"). CHỈ đổi nguồn nhịp (đọc
  //   từ zoneClock), KHÔNG đổi bất kỳ số boss nào (interval 8.0,
  //   firstDelay 5.0, damage 30, telegraph 85/1.1 giữ nguyên trong
  //   js/monsters.js; lịch chiêu boss đọc cùng đồng hồ qua opts.zoneClock
  //   truyền ở updateMonster — xem monsters.js updateMonster).
  // - Một chu kỳ 8 giây: [báo trước 2.0s: tiếng rít + telegraph vùng 2.0s
  //   (≥0.7s theo luật) trên từng họng] -> [phun 1.0s: đứng trong họng thì
  //   chịu sát thương Hỏa lớn, một lần mỗi đợt phun] -> [yên 5.0s].
  // - Chỉ thị hình ảnh: một entry 'lava_vent' mỗi họng trong visualEffects
  //   (vẽ cùng lớp đất như trũng sương/mặt băng, không sinh ảnh raster
  //   mới); pha của họng (calm/warn/erupt) cập nhật theo zoneClock.
  // - Trạng thái nhịp là trạng thái phiên (module), không lưu save: đổi
  //   map thì reset; save cũ nạp an toàn, không cần trường v1 mới.
  // - updateLava(dt, p) nhận người chơi tường minh (mặc định player của
  //   module) để test Node gọi trực tiếp được như updatePoison/updateIce.
  // ============================================================
  // Chu kỳ + mốc nhịp KHÓA THEO SỐ BOSS HỎA (không phải số tự chế):
  // bossSkill.interval = 8.0, firstDelay = 5.0 (js/monsters.js) — test
  // v1-mo-lua.mjs kiểm tĩnh hai số này khớp hằng số dưới đây.
  var LAVA_CYCLE_SEC = 8.0;      // chu kỳ phun = interval chiêu boss Hỏa
  var LAVA_BEAT_OFFSET = 5.0;    // nhịp phun đầu tại zoneClock = firstDelay boss Hỏa
  var LAVA_TELEGRAPH_SEC = 2.0;  // báo trước mỗi đợt phun (hồ sơ 01 §3: 2 giây)
  // PROVISIONAL (hồ sơ 01 không cho số, chờ Bui phán):
  var LAVA_ERUPTION_SEC = 1.0;   // cột dung nham đứng sau nhịp phun (giây)
  var LAVA_DAMAGE = 25;          // máu trừ khi đứng trong họng lúc phun ("sát thương Hỏa lớn")
  var lavaMapId = null;          // map của trạng thái nhịp hiện tại (reset khi đổi map)
  var lavaWarnCycle = -2;        // cycleIndex đã xếp telegraph báo trước (-2 = chưa xếp)
  var lavaHitCycle = -2;         // cycleIndex đã gây sát thương phun (-2 = chưa gây)

  /** Pha nhịp dung nham tại một mốc zoneClock cho trước (hàm thuần, để test). */
  function lavaPhaseAt(clock) {
    var c = (typeof clock === 'number' && isFinite(clock)) ? clock : zoneClock;
    var t = (c - LAVA_BEAT_OFFSET) % LAVA_CYCLE_SEC;
    if (t < 0) t += LAVA_CYCLE_SEC;
    return t;
  }

  /** Chỉ số chu kỳ phun chứa mốc zoneClock cho trước (âm trước nhịp đầu). */
  function lavaCycleIndexAt(clock) {
    var c = (typeof clock === 'number' && isFinite(clock)) ? clock : zoneClock;
    return Math.floor((c - LAVA_BEAT_OFFSET) / LAVA_CYCLE_SEC);
  }

  /** Pha nhịp hiện tại: 'calm' (yên), 'warn' (báo trước), 'erupt' (đang phun). */
  function lavaPhaseNow() {
    var phase = lavaPhaseAt(zoneClock);
    if (phase < LAVA_ERUPTION_SEC) return 'erupt';
    if (phase >= LAVA_CYCLE_SEC - LAVA_TELEGRAPH_SEC) return 'warn';
    return 'calm';
  }

  /** Các họng phun dung nham của map hiện tại ([] nếu map không có). */
  function getLavaVents() {
    var list = getZoneHazardsForCurrentMap();
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].kind === 'lava_vent') out.push(list[i]);
    }
    return out;
  }

  /** Entry 'lava_vent' của một họng (null nếu chưa có). */
  function getLavaVentFx(ventId) {
    for (var i = 0; i < visualEffects.length; i++) {
      if (visualEffects[i].type === 'lava_vent' && visualEffects[i].ventId === ventId) return visualEffects[i];
    }
    return null;
  }

  /**
   * Duy trì chỉ thị hình ảnh họng phun: một entry 'lava_vent' mỗi họng
   * trong visualEffects khi ở Mỏ Lửa, gỡ khi sang map khác. Entry được
   * làm mới pha (calm/warn/erupt) theo zoneClock và timer luôn đặt lại
   * 1.0 giây để updateVisualEffects không gỡ giữa hai khung.
   */
  function maintainLavaFx() {
    var vents = getLavaVents();
    var phase = lavaPhaseNow();
    for (var i = 0; i < vents.length; i++) {
      var vent = vents[i];
      var shape = getHazardActiveShape(vent);
      if (!shape || shape.kind !== 'circle') continue;
      var fx = getLavaVentFx(vent.id);
      if (fx) {
        fx.x = shape.cx;
        fx.y = shape.cy;
        fx.radius = shape.r;
        fx.shape = shape;
        fx.phase = phase;
        fx.timer = 1.0;
      } else {
        visualEffects.push({
          type: 'lava_vent',
          ventId: vent.id,
          x: shape.cx,
          y: shape.cy,
          radius: shape.r,
          shape: shape,
          phase: phase,
          timer: 1.0,
          duration: 1.0,
          color: 'rgba(255, 110, 30, 0.8)',
          hazardId: vent.id || null,
          seed: Math.random() * 10
        });
      }
    }
    // Gỡ entry của họng không còn thuộc map hiện tại.
    for (var j = visualEffects.length - 1; j >= 0; j--) {
      var e = visualEffects[j];
      if (e.type !== 'lava_vent') continue;
      var stillHere = false;
      for (var k = 0; k < vents.length; k++) {
        if (vents[k].id === e.ventId) { stillHere = true; break; }
      }
      if (!stillHere) visualEffects.splice(j, 1);
    }
  }

  /** Người chơi có đang đứng trong họng phun nào không (trả về họng đó). */
  function lavaVentAtPlayer(pl) {
    var here = zoneHazardsAt(pl.x, pl.y);
    for (var i = 0; i < here.length; i++) {
      if (here[i].kind === 'lava_vent') return here[i];
    }
    return null;
  }

  /**
   * Cập nhật cơ chế dung nham Mỏ Lửa theo dt. Gọi trong update chính, ngay
   * sau updateIce. p mặc định là player của module.
   */
  function updateLava(dt, p) {
    var pl = p || player;
    if (!pl || !mapData) return;
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) return;

    // Đổi map -> trạng thái nhịp của map cũ không mang sang.
    if (lavaMapId !== currentMapId) {
      lavaWarnCycle = -2;
      lavaHitCycle = -2;
      lavaMapId = currentMapId;
    }

    // Chỉ thị hình ảnh họng phun luôn duy trì theo map hiện tại.
    maintainLavaFx();

    var vents = getLavaVents();
    if (vents.length === 0) return;
    // Đã gục — không chịu thêm sát thương phun.
    if (pl.hp <= 0) return;

    var phase = lavaPhaseNow();
    var cycle = lavaCycleIndexAt(zoneClock);

    if (phase === 'warn' && lavaWarnCycle !== cycle) {
      // Vào cửa sổ báo trước 2.0s: xếp đúng một telegraph mỗi họng (thời
      // lượng 2.0s, ≥0.7s theo luật — queueZoneTelegraph tự nâng nếu dưới
      // 0.7s) + tiếng rít báo trước, một lần mỗi chu kỳ.
      for (var i = 0; i < vents.length; i++) {
        var shape = getHazardActiveShape(vents[i]);
        if (!shape || shape.kind !== 'circle') continue;
        queueZoneTelegraph({
          x: shape.cx, y: shape.cy, radius: shape.r, shape: shape,
          duration: LAVA_TELEGRAPH_SEC,
          color: 'rgba(255, 110, 30, 0.9)', label: 'Dung nham sắp phun!', hazardId: vents[i].id
        });
      }
      lavaWarnCycle = cycle;
      if (audioAPI && audioAPI.playLavaWarn) audioAPI.playLavaWarn();
    }

    if (phase === 'erupt' && lavaHitCycle !== cycle) {
      // Vào cửa sổ phun: người chơi đang đứng trong họng thì chịu một lần
      // sát thương Hỏa của đợt phun này (đứng ngoài thì không sao; vào
      // họng giữa chừng lúc đang phun vẫn dính một lần của đợt này — mốc
      // chu kỳ chỉ đặt khi thực sự gây sát thương).
      var vent = lavaVentAtPlayer(pl);
      if (vent && !(pl === player && p2bBlocksDamage())) {
        pl.hp = Math.max(0, (pl.hp || 0) - LAVA_DAMAGE);
        lastCombatTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
        spawnDamageNumber(pl.x, pl.y - 45, LAVA_DAMAGE, 'hoa', false);
        spawnFloatingText('Dung nham phun!', pl.x, pl.y - 70, '#ff9a5c');
        if (audioAPI && audioAPI.playLavaErupt) audioAPI.playLavaErupt();
        // Chỉ gọi xử lý gục khi người chơi bị phun chính là player của module
        // (trình duyệt thật); test Node truyền người chơi giả thì chỉ trừ máu.
        if (pl.hp <= 0 && pl === player) handlePlayerDeath();
        lavaHitCycle = cycle;
      }
    }
  }

  // ============================================================
  // ĐỢT V1 — CHẶNG 4: HOANG MẠC — BÃO CÁT + CÁT LÚN (hồ sơ 01 §4)
  // - Bão cát theo chu kỳ đọc từ zoneClock của chặng 0 (map `hoang-mac`,
  //   cờ `sandStorm.enabled` trong mapdata.js): chu kỳ 90 giây =
  //   [yên 55s] -> [báo trước 5s] -> [bão 30s]. Khi bão:
  //   + lớp phủ giảm tầm nhìn vẽ trên canvas (drawSandStormOverlay, vẽ SAU
  //     thực thể để che cả người chơi/quái, TRƯỚC màn đen chuyển cảnh);
  //   + hệ số tốc độ gió trong khối di chuyển: currentSpeed nhân
  //     (1 - SAND_STORM_SLOW_RATIO) — người chơi di chuyển chậm hơn khi bão
  //     (áp cho cả điều khiển trực tiếp lẫn đường đi tự động, chỉ đổi TỐC
  //     ĐỘ, không đổi logic dẫn đường HOBANGFIX).
  // - Chỉ thị hình ảnh: entry 'sand_storm' trong visualEffects theo mẫu
  //   chặng 1–3 (giữ đúng một entry, cập nhật pha + vị trí người chơi mỗi
  //   khung, gỡ khi sang map khác); không sinh ảnh raster mới.
  // - Cát lún: hazard kind 'cat_lun' (tròn r=90) khai trong zoneHazards của
  //   hoang-mac. Đứng trong ô thì playerSlowRatio tăng dần theo thời gian
  //   đứng; ra khỏi ô thì giảm dần. Trần làm chậm 65% (còn 35% tốc độ) nên
  //   người chơi vẫn tự bước ra được, không kẹt cứng. Không đè hiệu ứng
  //   làm chậm mạnh hơn từ nguồn khác (đòn quái/chiêu boss).
  // - Âm thanh: audioAPI.playSandWindGust() khi gió nổi (báo trước, cường
  //   độ thấp) và khi bão ập tới (cường độ 1) — hàm mới trong js/audio.js.
  // - MỌI số dưới đây là PROVISIONAL (hồ sơ 01 §4 không cho số, chờ Bui
  //   phán): chu kỳ bão/nghỉ, mức giảm tầm nhìn, mức ảnh hưởng di chuyển
  //   khi bão; tốc độ chậm dần + trần làm chậm + tốc độ hồi của cát lún.
  // - Trạng thái là trạng thái phiên (module), KHÔNG thêm trường save: đổi
  //   map thì tự reset; save cũ nạp an toàn.
  // - updateSandStorm(dt, p) / updateQuicksand(dt, p) nhận người chơi
  //   tường minh (mặc định player của module) như updatePoison/updateIce/
  //   updateLava để test Node gọi trực tiếp được.
  // ============================================================
  var SAND_STORM_CYCLE_SEC = 90;          // PROVISIONAL: chu kỳ bão/nghỉ (hồ sơ không cho số)
  var SAND_STORM_DURATION_SEC = 30;       // PROVISIONAL: thời lượng có bão trong chu kỳ
  var SAND_STORM_WARN_SEC = 5;            // PROVISIONAL: báo trước khi bão ập tới (≥ 0.7s luật telegraph)
  var SAND_STORM_VISIBILITY_ALPHA = 0.45; // PROVISIONAL: mức giảm tầm nhìn (alpha lớp phủ khi bão)
  var SAND_STORM_SLOW_RATIO = 0.30;       // PROVISIONAL: gió bão làm chậm 30% tốc độ di chuyển
  var CAT_LUN_SLOW_PER_SEC = 0.06;        // PROVISIONAL: chậm thêm mỗi giây đứng trong cát lún
  var CAT_LUN_SLOW_MAX = 0.65;            // PROVISIONAL: trần làm chậm (còn 35% tốc độ — vẫn thoát được)
  var CAT_LUN_RECOVER_PER_SEC = 0.20;     // PROVISIONAL: tốc độ hồi khi ra khỏi ô cát lún
  var quicksandSlow = 0;                  // mức chậm cát lún hiện tại (0..CAT_LUN_SLOW_MAX)
  var quicksandCellId = null;             // ô cát lún người chơi đang đứng (null = ngoài)
  var quicksandAppliedDelta = 0;          // phần cát lún đã cộng vào playerSlowRatio khung trước
  var quicksandMapId = null;              // map của trạng thái cát lún (reset khi đổi map)
  var sandStormMapId = null;              // map của trạng thái bão (reset khi đổi map)
  var sandStormWarnCycle = -2;            // cycleIndex đã báo "gió nổi" (-2 = chưa)
  var sandStormGustCycle = -2;            // cycleIndex đã phát tiếng bão ập tới (-2 = chưa)

  /** Map hiện tại có bão cát không (hoang-mac khai sandStorm.enabled). */
  function hasSandStorm() {
    return !!(mapData && mapData.sandStorm && mapData.sandStorm.enabled);
  }

  /** Pha bão cát tại một mốc zoneClock cho trước (hàm thuần, để test). */
  function sandStormPhaseAt(clock) {
    var c = (typeof clock === 'number' && isFinite(clock)) ? clock : zoneClock;
    var t = c % SAND_STORM_CYCLE_SEC;
    if (t < 0) t += SAND_STORM_CYCLE_SEC;
    var calmEnd = SAND_STORM_CYCLE_SEC - SAND_STORM_DURATION_SEC - SAND_STORM_WARN_SEC;
    var warnEnd = SAND_STORM_CYCLE_SEC - SAND_STORM_DURATION_SEC;
    if (t >= warnEnd) return 'storm';
    if (t >= calmEnd) return 'warn';
    return 'calm';
  }

  /** Chỉ số chu kỳ bão chứa mốc zoneClock cho trước. */
  function sandStormCycleIndexAt(clock) {
    var c = (typeof clock === 'number' && isFinite(clock)) ? clock : zoneClock;
    return Math.floor(c / SAND_STORM_CYCLE_SEC);
  }

  /** Pha bão cát hiện tại: 'calm' | 'warn' | 'storm'. */
  function sandStormPhaseNow() {
    return sandStormPhaseAt(zoneClock);
  }

  /**
   * Hệ số làm chậm do gió bão (0 khi không bão / map không có bão). Khối di
   * chuyển trong update() nhân currentSpeed với (1 - giá trị này).
   */
  function sandStormWindSlowRatio() {
    if (!hasSandStorm()) return 0;
    return sandStormPhaseNow() === 'storm' ? SAND_STORM_SLOW_RATIO : 0;
  }

  /** Entry 'sand_storm' đang duy trì trong visualEffects (null nếu chưa có). */
  function getSandStormFx() {
    for (var i = 0; i < visualEffects.length; i++) {
      if (visualEffects[i].type === 'sand_storm') return visualEffects[i];
    }
    return null;
  }

  /**
   * Duy trì chỉ thị bão cát: đúng một entry 'sand_storm' khi ở map có bão,
   * bám theo người chơi (lớp phủ phủ kín khung hình), cập nhật pha theo
   * zoneClock; gỡ khi sang map khác. Timer luôn đặt lại 1.0 giây để
   * updateVisualEffects không gỡ giữa hai khung.
   */
  function maintainSandStormFx(pl, phase) {
    var fx = getSandStormFx();
    if (fx) {
      fx.x = pl.x;
      fx.y = pl.y;
      fx.phase = phase;
      fx.timer = 1.0;
    } else {
      visualEffects.push({
        type: 'sand_storm',
        x: pl.x,
        y: pl.y,
        phase: phase,
        timer: 1.0,
        duration: 1.0,
        seed: Math.random() * 10
      });
    }
    // Loại entry trùng (nếu có) — chỉ giữ đúng một lớp bão.
    var kept = false;
    for (var j = visualEffects.length - 1; j >= 0; j--) {
      if (visualEffects[j].type !== 'sand_storm') continue;
      if (!kept) { kept = true; continue; }
      visualEffects.splice(j, 1);
    }
  }

  /** Gỡ mọi entry bão cát (rời map có bão). */
  function clearSandStormFx() {
    for (var i = visualEffects.length - 1; i >= 0; i--) {
      if (visualEffects[i].type === 'sand_storm') visualEffects.splice(i, 1);
    }
  }

  /**
   * Trả playerSlowRatio về nền trước khi cát lún ghi vào (bỏ đúng phần cát
   * lún đã cộng, giữ hiệu ứng làm chậm khác nếu còn). Dùng khi đổi map/reset.
   */
  function restoreQuicksandSlow() {
    if (quicksandAppliedDelta > 0) {
      playerSlowRatio = Math.max(0, playerSlowRatio - quicksandAppliedDelta);
      if (playerSlowRatio <= 0.0001) {
        playerSlowRatio = 0;
        playerSlowTimer = 0;
      }
    }
    quicksandAppliedDelta = 0;
  }

  /** Các ô cát lún của map hiện tại ([] nếu map không có). */
  function getQuicksandCells() {
    var list = getZoneHazardsForCurrentMap();
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].kind === 'cat_lun') out.push(list[i]);
    }
    return out;
  }

  /** Entry 'cat_lun' của một ô (null nếu chưa có). */
  function getQuicksandFx(cellId) {
    for (var i = 0; i < visualEffects.length; i++) {
      if (visualEffects[i].type === 'cat_lun' && visualEffects[i].cellId === cellId) return visualEffects[i];
    }
    return null;
  }

  /**
   * Duy trì chỉ thị hình ảnh ô cát lún: một entry 'cat_lun' mỗi ô trong
   * visualEffects khi ở Hoang Mạc, gỡ khi sang map khác; timer làm mới
   * 1.0 giây mỗi khung. Vẽ cùng lớp đất như trũng sương/mặt băng/họng phun.
   */
  function maintainQuicksandFx() {
    var cells = getQuicksandCells();
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      var shape = getHazardActiveShape(cell);
      if (!shape || shape.kind !== 'circle') continue;
      var fx = getQuicksandFx(cell.id);
      if (fx) {
        fx.x = shape.cx;
        fx.y = shape.cy;
        fx.radius = shape.r;
        fx.shape = shape;
        fx.timer = 1.0;
      } else {
        visualEffects.push({
          type: 'cat_lun',
          cellId: cell.id,
          x: shape.cx,
          y: shape.cy,
          radius: shape.r,
          shape: shape,
          timer: 1.0,
          duration: 1.0,
          color: 'rgba(196, 158, 92, 0.8)',
          hazardId: cell.id || null,
          seed: Math.random() * 10
        });
      }
    }
    // Gỡ entry của ô không còn thuộc map hiện tại.
    for (var j = visualEffects.length - 1; j >= 0; j--) {
      var e = visualEffects[j];
      if (e.type !== 'cat_lun') continue;
      var stillHere = false;
      for (var k = 0; k < cells.length; k++) {
        if (cells[k].id === e.cellId) { stillHere = true; break; }
      }
      if (!stillHere) visualEffects.splice(j, 1);
    }
  }

  /** Ô cát lún người chơi đang đứng (null nếu ngoài mọi ô). */
  function quicksandCellAtPlayer(pl) {
    var here = zoneHazardsAt(pl.x, pl.y);
    for (var i = 0; i < here.length; i++) {
      if (here[i].kind === 'cat_lun') return here[i];
    }
    return null;
  }

  /**
   * Cập nhật cơ chế bão cát Hoang Mạc theo dt. Gọi trong update chính, ngay
   * sau updateLava (trước updateQuicksand). p mặc định là player của module.
   */
  function updateSandStorm(dt, p) {
    var pl = p || player;
    if (!pl || !mapData) return;
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) return;

    // Map không có bão (hoặc vừa rời Hoang Mạc): gỡ lớp phủ + reset nhịp.
    if (!hasSandStorm()) {
      clearSandStormFx();
      sandStormMapId = null;
      sandStormWarnCycle = -2;
      sandStormGustCycle = -2;
      return;
    }

    // Đổi map -> nhịp bão của map cũ không mang sang.
    if (sandStormMapId !== currentMapId) {
      sandStormWarnCycle = -2;
      sandStormGustCycle = -2;
      sandStormMapId = currentMapId;
    }

    var phase = sandStormPhaseNow();
    var cycle = sandStormCycleIndexAt(zoneClock);

    maintainSandStormFx(pl, phase);

    if (phase === 'warn' && sandStormWarnCycle !== cycle) {
      // Gió bắt đầu nổi: báo bằng chữ bay + tiếng gió nhẹ (báo trước
      // SAND_STORM_WARN_SEC giây, trên luật telegraph ≥ 700 ms).
      sandStormWarnCycle = cycle;
      spawnFloatingText('Gió cát nổi lên...', pl.x, pl.y - 70, '#f0d79a');
      if (audioAPI && audioAPI.playSandWindGust) audioAPI.playSandWindGust(0.45);
    }

    if (phase === 'storm' && sandStormGustCycle !== cycle) {
      // Bão ập tới: chữ báo + tiếng gió mạnh một lần mỗi chu kỳ.
      sandStormGustCycle = cycle;
      spawnFloatingText('Bão cát ập tới!', pl.x, pl.y - 70, '#e8c27a');
      if (audioAPI && audioAPI.playSandWindGust) audioAPI.playSandWindGust(1);
    }
  }

  /**
   * Cập nhật cơ chế cát lún Hoang Mạc theo dt. Gọi trong update chính, ngay
   * sau updateSandStorm. Đứng trong ô thì mức chậm tăng dần, ra khỏi ô thì
   * hồi dần; mức chậm được ghi vào playerSlowRatio đúng như brief chặng 4
   * (khối di chuyển tính currentSpeed = SPEED * (1 - playerSlowRatio)).
   * p mặc định là player của module.
   */
  function updateQuicksand(dt, p) {
    var pl = p || player;
    if (!pl || !mapData) return;
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) return;

    // Chỉ thị hình ảnh ô cát lún luôn duy trì theo map hiện tại.
    maintainQuicksandFx();

    // Đổi map -> mức chậm của map cũ không mang sang.
    if (quicksandMapId !== currentMapId) {
      restoreQuicksandSlow();
      quicksandSlow = 0;
      quicksandCellId = null;
      quicksandMapId = currentMapId;
    }

    var cell = quicksandCellAtPlayer(pl);
    if (cell) {
      if (quicksandCellId !== cell.id) {
        quicksandCellId = cell.id;
        spawnFloatingText('Cát lún!', pl.x, pl.y - 70, '#f2d68b');
      }
      // Đứng càng lâu càng lún: mức chậm tăng đều tới trần (PROVISIONAL).
      quicksandSlow = Math.min(CAT_LUN_SLOW_MAX, quicksandSlow + CAT_LUN_SLOW_PER_SEC * dt);
    } else {
      quicksandCellId = null;
      // Ra khỏi ô: tốc độ hồi dần (PROVISIONAL).
      quicksandSlow = Math.max(0, quicksandSlow - CAT_LUN_RECOVER_PER_SEC * dt);
    }

    // Áp vào đúng playerSlowRatio (brief chặng 4). Giữ hiệu ứng làm chậm
    // mạnh hơn từ nguồn khác (đòn quái/chiêu boss): nền = giá trị đang ghi
    // trừ phần cát lún đã cộng ở khung trước, nhờ vậy phần hồi của cát lún
    // không bị chính giá trị cũ của nó chặn lại.
    var baseSlow = (playerSlowTimer > 0) ? Math.max(0, playerSlowRatio - quicksandAppliedDelta) : 0;
    var effSlow = Math.max(baseSlow, quicksandSlow);
    if (effSlow > 0.0001) {
      playerSlowRatio = effSlow;
      playerSlowTimer = Math.max(playerSlowTimer, 0.15);
      quicksandAppliedDelta = effSlow - baseSlow;
    } else {
      // Không còn mức chậm nào đang hiệu lực: trả về 0 hẳn để tốc độ hồi đủ
      // ngay khi cát lún tan (không để giá trị cũ nằm lại trong playerSlowRatio).
      playerSlowRatio = 0;
      playerSlowTimer = 0;
      quicksandAppliedDelta = 0;
    }
    return quicksandSlow;
  }

  /**
   * Đợt V1 chặng 4: lớp phủ bão cát — vẽ SAU thực thể (che cả người chơi và
   * quái để giảm tầm nhìn đúng nghĩa), TRƯỚC màn đen chuyển cảnh. Chỉ vẽ khi
   * ở map có bão và pha warn/storm; pha warn mờ dần lên, pha storm đặc hơn +
   * các vệt gió chéo chạy. PROVISIONAL: mức giảm tầm nhìn
   * SAND_STORM_VISIBILITY_ALPHA (hồ sơ 01 §4 không cho số).
   */
  function drawSandStormOverlay() {
    if (!ctx || !canvas || !hasSandStorm()) return;
    var phase = sandStormPhaseNow();
    if (phase === 'calm') return;
    var t = zoneClock % SAND_STORM_CYCLE_SEC;
    if (t < 0) t += SAND_STORM_CYCLE_SEC;
    var warnStart = SAND_STORM_CYCLE_SEC - SAND_STORM_DURATION_SEC - SAND_STORM_WARN_SEC;
    var nowS = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0;
    var alpha;
    if (phase === 'warn') {
      var warnP = Math.max(0, Math.min(1, (t - warnStart) / SAND_STORM_WARN_SEC));
      alpha = SAND_STORM_VISIBILITY_ALPHA * 0.45 * warnP;
    } else {
      var stormPulse = 0.5 + 0.5 * Math.sin(nowS * 2.4);
      alpha = SAND_STORM_VISIBILITY_ALPHA * (0.85 + 0.15 * stormPulse);
    }
    ctx.save();
    ctx.fillStyle = 'rgba(196, 158, 92, ' + Math.min(0.85, alpha) + ')';
    ctx.fillRect(camera.x - 20, camera.y - 20, camera.viewportW + 40, camera.viewportH + 40);
    if (phase === 'storm') {
      // Vệt gió cát chéo chạy ngang khung hình (chỉ thị, không gây hại).
      ctx.strokeStyle = 'rgba(255, 236, 196, 0.32)';
      ctx.lineWidth = 2;
      for (var si = 0; si < 12; si++) {
        var sy = camera.y + ((si * 53 + nowS * 260) % (camera.viewportH + 120)) - 60;
        var sx = camera.x + ((si * 137 + nowS * 620) % (camera.viewportW + 160)) - 80;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + 70, sy - 14);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ============================================================
  // ĐỢT V1 — CHẶNG 5: KIẾM TRỦNG HUYỀN THIẾT — KIẾM VŨ CHU KỲ + KIẾM KHÍ QUÉT (hồ sơ 01 §5)
  // - Kiếm Vũ: đợt mưa kiếm theo chu kỳ (SWORD_RAIN_CYCLE_SEC = 120s,
  //   PROVISIONAL, hồ sơ [ĐỀ XUẤT] 4 phút). Đợt kéo dài 20s (đúng hồ sơ ghi
  //   rõ 20 giây), gồm các làn kiếm rơi cách nhau 4.0s. Mỗi điểm rơi có
  //   telegraph vệt sáng bạc (bán kính 65px, thời lượng 1.2s ≥ 700ms luật
  //   telegraph) + âm rung ngân kim loại playSwordRainWarn. Khi kiếm cắm
  //   xuống (playSwordFall): người chơi trong bán kính chịu sát thương Kim
  //   30 máu (SWORD_RAIN_DAMAGE, PROVISIONAL).
  // - Kiếm Khí Quét: 2 lối đi cố định (kind 'sword_sweep' khai trong
  //   mapdata.js) có luồng kiếm khí quét qua theo chu kỳ SWORD_SWEEP_CYCLE_SEC
  //   = 24s (PROVISIONAL). Báo trước 2.0s bằng vệt sáng bạc và tiếng rít
  //   playSwordSweepWarn (≥ 700ms), sau đó kiếm khí quét qua 1.5s
  //   (playSwordSweep). Người chơi trong làn bị trừ 25 máu
  //   (SWORD_SWEEP_DAMAGE, PROVISIONAL) một lần mỗi đợt quét.
  // - Quái hệ Kim tránh được hoặc miễn nhiễm theo hồ sơ 01 §5.
  // - Trạng thái phiên (module), không thêm trường save; đổi map tự reset.
  // - updateSwordRain(dt, p) / updateSwordSweep(dt, p) nhận p tường minh
  //   (mặc định player của module) để test Node gọi trực tiếp được.
  // ============================================================
  var SWORD_RAIN_CYCLE_SEC = 120;         // PROVISIONAL: chu kỳ đợt Kiếm Vũ (hồ sơ [ĐỀ XUẤT] 4 phút = 240s)
  var SWORD_RAIN_DURATION_SEC = 20;      // thời lượng đợt Kiếm Vũ (hồ sơ 01 §5: "kéo dài 20 giây")
  var SWORD_RAIN_WARN_SEC = 1.2;         // PROVISIONAL: thời lượng dấu báo trước khi kiếm rơi (≥ 0.7s)
  var SWORD_RAIN_INTERVAL_SEC = 4.0;     // PROVISIONAL: nhịp giữa các làn kiếm trong đợt Kiếm Vũ
  var SWORD_RAIN_DAMAGE = 30;            // PROVISIONAL: sát thương Kim khi trúng kiếm rơi
  var SWORD_RAIN_RADIUS = 65;            // PROVISIONAL: bán kính vùng sát thương của kiếm rơi

  var SWORD_SWEEP_CYCLE_SEC = 24.0;      // PROVISIONAL: chu kỳ quét kiếm khí
  var SWORD_SWEEP_WARN_SEC = 2.0;        // PROVISIONAL: thời lượng báo trước (≥ 0.7s)
  var SWORD_SWEEP_DURATION_SEC = 1.5;    // PROVISIONAL: thời lượng kiếm khí quét qua lối đi
  var SWORD_SWEEP_DAMAGE = 25;           // PROVISIONAL: sát thương Kim khi trúng vệt quét

  var swordRainMapId = null;
  var swordRainWarnCycle = -2;
  var swordRainActiveCycle = -2;
  var swordRainLastWaveIndex = -1;
  var swordRainActiveTelegraphs = []; // mảng { cx, cy, r, explodeAt, struck }

  var swordSweepMapId = null;
  var swordSweepWarnCycle = -2;
  var swordSweepActiveCycle = -2;
  var swordSweepHitCycle = -2;

  function hasSwordStorm() {
    return Boolean(mapData && (mapData.id === 'kiem-trung' || (mapData.swordStorm && mapData.swordStorm.enabled)));
  }

  function swordRainCycleIndexAt(clock) {
    if (typeof clock !== 'number' || !isFinite(clock) || clock < 0) return 0;
    return Math.floor(clock / SWORD_RAIN_CYCLE_SEC);
  }

  function swordRainPhaseAt(clock) {
    if (typeof clock !== 'number' || !isFinite(clock) || clock < 0) return 'calm';
    var t = clock % SWORD_RAIN_CYCLE_SEC;
    if (t < 0) t += SWORD_RAIN_CYCLE_SEC;
    var activeStart = SWORD_RAIN_CYCLE_SEC - SWORD_RAIN_DURATION_SEC;
    var warnStart = activeStart - 5.0;
    if (t < warnStart) return 'calm';
    if (t < activeStart) return 'warn';
    return 'active';
  }

  function swordRainPhaseNow() {
    return swordRainPhaseAt(zoneClock);
  }

  function resetSwordRain() {
    swordRainMapId = null;
    swordRainWarnCycle = -2;
    swordRainActiveCycle = -2;
    swordRainLastWaveIndex = -1;
    swordRainActiveTelegraphs = [];
  }

  function swordSweepCycleIndexAt(clock) {
    if (typeof clock !== 'number' || !isFinite(clock) || clock < 0) return 0;
    return Math.floor(clock / SWORD_SWEEP_CYCLE_SEC);
  }

  function swordSweepPhaseAt(clock) {
    if (typeof clock !== 'number' || !isFinite(clock) || clock < 0) return 'calm';
    var t = clock % SWORD_SWEEP_CYCLE_SEC;
    if (t < 0) t += SWORD_SWEEP_CYCLE_SEC;
    var warnStart = SWORD_SWEEP_CYCLE_SEC - SWORD_SWEEP_DURATION_SEC - SWORD_SWEEP_WARN_SEC;
    var sweepStart = SWORD_SWEEP_CYCLE_SEC - SWORD_SWEEP_DURATION_SEC;
    if (t < warnStart) return 'calm';
    if (t < sweepStart) return 'warn';
    return 'sweep';
  }

  function swordSweepPhaseNow() {
    return swordSweepPhaseAt(zoneClock);
  }

  function resetSwordSweep() {
    swordSweepMapId = null;
    swordSweepWarnCycle = -2;
    swordSweepActiveCycle = -2;
    swordSweepHitCycle = -2;
  }

  function getSwordSweepLanes() {
    if (!mapData || !Array.isArray(mapData.zoneHazards)) return [];
    var out = [];
    for (var i = 0; i < mapData.zoneHazards.length; i++) {
      var hz = mapData.zoneHazards[i];
      if (hz && hz.kind === 'sword_sweep') out.push(hz);
    }
    return out;
  }

  function isPlayerInSwordSweepLane(pl, lane) {
    if (!pl || !lane || !lane.shape) return false;
    return zonePointInShape(pl.x, pl.y, lane.shape);
  }

  function maintainSwordSweepFx(phase) {
    var lanes = getSwordSweepLanes();
    var existing = {};
    for (var i = 0; i < visualEffects.length; i++) {
      var fx = visualEffects[i];
      if (fx && fx.type === 'sword_sweep') existing[fx.laneId] = fx;
    }
    for (var l = 0; l < lanes.length; l++) {
      var lane = lanes[l];
      var entry = existing[lane.id];
      if (!entry) {
        visualEffects.push({
          type: 'sword_sweep',
          laneId: lane.id,
          shape: lane.shape,
          phase: phase,
          timer: 1.0,
          duration: 1.0
        });
      } else {
        entry.phase = phase;
        entry.timer = 1.0;
        entry.duration = 1.0;
        delete existing[lane.id];
      }
    }
    for (var staleId in existing) {
      var stale = existing[staleId];
      var idx = visualEffects.indexOf(stale);
      if (idx !== -1) visualEffects.splice(idx, 1);
    }
  }

  function clearSwordSweepFx() {
    for (var i = visualEffects.length - 1; i >= 0; i--) {
      if (visualEffects[i].type === 'sword_sweep' || visualEffects[i].type === 'sword_fall_strike') {
        visualEffects.splice(i, 1);
      }
    }
  }

  function updateSwordRain(dt, p) {
    var pl = p || player;
    if (!pl || !mapData) return;
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) return;

    if (!hasSwordStorm()) {
      clearSwordSweepFx();
      resetSwordRain();
      return;
    }

    if (swordRainMapId !== currentMapId) {
      resetSwordRain();
      swordRainMapId = currentMapId;
    }

    var phase = swordRainPhaseNow();
    var cycle = swordRainCycleIndexAt(zoneClock);

    if (phase === 'warn' && swordRainWarnCycle !== cycle) {
      swordRainWarnCycle = cycle;
      spawnFloatingText('Kiếm khí chấn động, Kiếm Vũ sắp tới!', pl.x, pl.y - 70, '#d8ecf8');
      if (audioAPI && audioAPI.playSwordRainWarn) audioAPI.playSwordRainWarn();
    }

    if (phase === 'active') {
      if (swordRainActiveCycle !== cycle) {
        swordRainActiveCycle = cycle;
        swordRainLastWaveIndex = -1;
        spawnFloatingText('Kiếm Vũ hạ xuống!', pl.x, pl.y - 70, '#eaf4fc');
      }

      var t = zoneClock % SWORD_RAIN_CYCLE_SEC;
      if (t < 0) t += SWORD_RAIN_CYCLE_SEC;
      var activeStart = SWORD_RAIN_CYCLE_SEC - SWORD_RAIN_DURATION_SEC;
      var wave = Math.floor((t - activeStart) / SWORD_RAIN_INTERVAL_SEC);

      if (wave !== swordRainLastWaveIndex && wave >= 0 && wave < Math.floor(SWORD_RAIN_DURATION_SEC / SWORD_RAIN_INTERVAL_SEC)) {
        swordRainLastWaveIndex = wave;
        // Lấy danh sách điểm rơi từ mapdata hoặc mặc định
        var holder = getMapDataHolder();
        var spots = (holder && Array.isArray(holder.SWORD_RAIN_SPOTS_KIEM_TRUNG))
          ? holder.SWORD_RAIN_SPOTS_KIEM_TRUNG
          : [];
        if (spots.length > 0) {
          // Mỗi đợt chọn 3 điểm rơi phân tán theo wave
          var waveSpots = [];
          for (var s = 0; s < 3; s++) {
            var spotIdx = (wave * 3 + s) % spots.length;
            waveSpots.push(spots[spotIdx]);
          }
          for (var wi = 0; wi < waveSpots.length; wi++) {
            var sp = waveSpots[wi];
            queueZoneTelegraph({
              shape: { kind: 'circle', cx: sp.cx, cy: sp.cy, r: sp.r || SWORD_RAIN_RADIUS },
              duration: SWORD_RAIN_WARN_SEC,
              label: 'Kiếm Vũ',
              color: '#d4eaf7'
            });
            swordRainActiveTelegraphs.push({
              cx: sp.cx,
              cy: sp.cy,
              r: sp.r || SWORD_RAIN_RADIUS,
              explodeAt: zoneClock + SWORD_RAIN_WARN_SEC,
              struck: false
            });
          }
          if (audioAPI && audioAPI.playSwordRainWarn) audioAPI.playSwordRainWarn();
        }
      }
    }

    // Cập nhật các điểm kiếm đang rơi
    for (var i = swordRainActiveTelegraphs.length - 1; i >= 0; i--) {
      var item = swordRainActiveTelegraphs[i];
      if (zoneClock >= item.explodeAt) {
        if (!item.struck) {
          item.struck = true;
          // Hiệu ứng kiếm cắm
          visualEffects.push({
            type: 'sword_fall_strike',
            x: item.cx,
            y: item.cy,
            radius: item.r,
            timer: 0.5,
            duration: 0.5
          });
          if (audioAPI && audioAPI.playSwordFall) audioAPI.playSwordFall();

          // Kiểm tra trúng người chơi
          var dx = pl.x - item.cx;
          var dy = pl.y - item.cy;
          if (Math.sqrt(dx * dx + dy * dy) <= item.r && !(pl === player && p2bBlocksDamage())) {
            pl.hp = Math.max(0, pl.hp - SWORD_RAIN_DAMAGE);
            spawnFloatingText('-' + SWORD_RAIN_DAMAGE + ' (Kiếm Vũ)', pl.x, pl.y - 70, '#d8ecf8');
            if (pl.hp <= 0 && pl === player && typeof handlePlayerDeath === 'function') {
              handlePlayerDeath();
            }
          }
        }
        swordRainActiveTelegraphs.splice(i, 1);
      }
    }
  }

  function updateSwordSweep(dt, p) {
    var pl = p || player;
    if (!pl || !mapData) return;
    if (typeof dt !== 'number' || !isFinite(dt) || dt <= 0) return;

    if (!hasSwordStorm()) {
      clearSwordSweepFx();
      resetSwordSweep();
      return;
    }

    if (swordSweepMapId !== currentMapId) {
      resetSwordSweep();
      swordSweepMapId = currentMapId;
    }

    var phase = swordSweepPhaseNow();
    var cycle = swordSweepCycleIndexAt(zoneClock);

    maintainSwordSweepFx(phase);

    if (phase === 'warn') {
      if (swordSweepWarnCycle !== cycle) {
        swordSweepWarnCycle = cycle;
        var lanes = getSwordSweepLanes();
        for (var l = 0; l < lanes.length; l++) {
          queueZoneTelegraph({
            shape: lanes[l].shape,
            duration: SWORD_SWEEP_WARN_SEC,
            label: 'Kiếm Khí Quét',
            color: '#e2f1ff'
          });
        }
        spawnFloatingText('Kiếm khí tụ lại...', pl.x, pl.y - 70, '#d0e8f8');
        if (audioAPI && audioAPI.playSwordSweepWarn) audioAPI.playSwordSweepWarn();
      }
    }

    if (phase === 'sweep') {
      if (swordSweepActiveCycle !== cycle) {
        swordSweepActiveCycle = cycle;
        spawnFloatingText('Kiếm khí quét qua!', pl.x, pl.y - 70, '#eaf4fc');
        if (audioAPI && audioAPI.playSwordSweep) audioAPI.playSwordSweep();
      }

      // Sát thương 1 lần mỗi chu kỳ nếu người chơi đứng trong bất kỳ làn quét nào
      if (swordSweepHitCycle !== cycle) {
        var sweepLanes = getSwordSweepLanes();
        var hit = false;
        for (var sl = 0; sl < sweepLanes.length; sl++) {
          if (isPlayerInSwordSweepLane(pl, sweepLanes[sl])) {
            hit = true;
            break;
          }
        }
        if (hit && !(pl === player && p2bBlocksDamage())) {
          swordSweepHitCycle = cycle;
          pl.hp = Math.max(0, pl.hp - SWORD_SWEEP_DAMAGE);
          spawnFloatingText('-' + SWORD_SWEEP_DAMAGE + ' (Kiếm Khí)', pl.x, pl.y - 70, '#eaf4fc');
          if (pl.hp <= 0 && pl === player && typeof handlePlayerDeath === 'function') {
            handlePlayerDeath();
          }
        }
      }
    }
  }

  // Chiến đấu người chơi
  var targetMonster = null;
  var basicAttackCd = 0;
  // Đợt SWINGFIX 2026-11-09: nhịp VUNG KIẾM của đòn thường. Người chơi báo
  // "đã cầm kiếm nhưng khi đánh quái không thấy vung kiếm": chẩn đoán đo
  // trong Chrome thật cho thấy lớp kiếm của GRIPFIX quay một góc TĨNH theo
  // hướng mặt (biên độ quay 0,0° ở cả 8 hướng trong suốt cửa sổ đánh) và
  // sát thương áp ngay trong cùng một lời gọi — thân không có khung đánh,
  // kiếm không có chuyển động, đòn không có khoảnh khắc ra đòn. Đợt này
  // diễn hoạt LỚP KIẾM quanh đúng điểm nắm đo của GRIPFIX (lên gối → ra
  // đòn → thu kiếm) và dời khoảnh khắc áp sát thương về đúng pha ra đòn;
  // mọi con số sát thương/hồi chiêu giữ nguyên bản live.
  var basicSwing = null; // { timer, duration, target, struck, whiff, whiffDir, armed }
  var SWING_DURATION = 0.26;
  var SWING_STRIKE_P = 0.50; // tiến độ mà lưỡi kiếm quét qua đường hướng mặt
  // Hình học vung theo hướng mặt (độ, 0 = đông, tăng theo chiều kim đồng
  // hồ như HH_WEAPON_BLADE): lưỡi quét 140° qua đúng đường hướng mặt —
  // điểm lên gối W = face − 95·dir, điểm qua đòn F = face + 45·dir.
  var HH_SWING = {
    south: { face: 90, dir: 1 }, southeast: { face: 45, dir: 1 },
    east: { face: 0, dir: 1 }, northeast: { face: -45, dir: -1 },
    north: { face: -90, dir: -1 }, northwest: { face: -135, dir: 1 },
    west: { face: 180, dir: -1 }, southwest: { face: 135, dir: -1 }
  };
  var lastGripWorld = null; // điểm nắm trên thế giới của khung vẽ gần nhất (SWINGFIX: tâm vệt chém)

  function swingShortestDelta(from, to) {
    var d = (to - from) % 360;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  }

  /** Góc lưỡi kiếm (độ, cùng quy ước HH_WEAPON_BLADE) tại tiến độ vung hiện tại. */
  function swingBladeAngle(dirName, restBlade) {
    if (!basicSwing) return restBlade;
    var sw = HH_SWING[dirName];
    if (!sw) return restBlade;
    var p = 1 - (basicSwing.timer / basicSwing.duration);
    var W = sw.face - 95 * sw.dir;
    var F = sw.face + 45 * sw.dir;
    var windDelta = swingShortestDelta(restBlade, W);
    if (p < 0.32) {
      // Lên gối: lưỡi đi từ tư thế treo về điểm W theo cung ngắn nhất
      var t = p / 0.32;
      var e = 1 - Math.pow(1 - t, 3);
      return restBlade + windDelta * e;
    }
    if (p < 0.54) {
      // Ra đòn: quét 140° qua đường hướng mặt, tăng tốc dần
      var t2 = (p - 0.32) / 0.22;
      return W + 140 * sw.dir * (t2 * t2);
    }
    // Thu kiếm: đi NGƯỢC LẠI đúng đường vừa vung ra (F -> W -> treo).
    // Cung ngắn nhất từ F về treo có hướng bắc chạy tiếp 141° theo chiều
    // ra đòn, cộng thành một vòng quay 360° quét qua cả sau lưng — đã đo
    // trong cổng swing-check và loại; thu theo vết vung đọc như một nhát
    // chém có đi có về, không vòng quay, không quét qua thân.
    var t3 = (p - 0.54) / 0.46;
    var e3 = t3 * t3 * (3 - 2 * t3);
    return F + (-140 * sw.dir - windDelta) * e3;
  }
  // Tự tìm đường theo nhiệm vụ + nút hành động theo ngữ cảnh (Đợt 2, lệnh Bui)
  var autoPath = { active: false, lastLegAt: 0, combatStamp: 0 };
  var currentActionMode = 'attack';
  var ACTION_PICKUP_RADIUS = 72;
  var DIR_VECTORS = [
    { x: 0, y: 1 }, { x: 0.7071, y: 0.7071 }, { x: 1, y: 0 }, { x: 0.7071, y: -0.7071 },
    { x: 0, y: -1 }, { x: -0.7071, y: -0.7071 }, { x: -1, y: 0 }, { x: -0.7071, y: 0.7071 }
  ];
  // Đợt K1: hồi chiêu theo id chiêu (registry là nguồn sự thật duy nhất về
  // thời gian hồi/tầm/hao phí — không còn biến cứng skill1Cd/skill2Cd).
  var skillCds = {};    // { skillId: giây còn lại }
  var castState = null; // chiêu đang vận: { def, target, timer, total }
  // Đợt K2: Tương Sinh Liên Hoàn (hồ sơ 02 §5) — chuỗi hệ của đòn vừa chuyển.
  var lienHoanState = { elem: null, stacks: 0 };
  // Đợt K2: hoạt ảnh tung chiêu bằng khung thật (vd Thái Cực Chưởng):
  // { def, timer, duration, row, frames } — thay hình nhân vật khi đang diễn.
  var skillCastAnim = null;
  // Đợt K2: ngưỡng đòn nặng ngắt vận chiêu = 10% máu tối đa (đầu trên của
  // khung "một đòn 5–10% máu tối đa" ở hồ sơ 49; hồ sơ 52 §3 không chốt
  // con số — cách đọc này ghi rõ trong docs/k2-report.md).
  var INTERRUPT_HP_FRACTION = 0.10;
  var lastCombatTime = 0;

  // ===========================================================================
  // ĐỢT P2A: THIỀN THẬT + THỔ NẠP + KINH MẠCH (hồ sơ 45)
  // Toàn bộ SỐ nằm trong MỘT object P2A_CONST của js/thien-tu.js; engine chỉ giữ
  // trạng thái đang ngồi ở đâu, tự đứng dậy khi nào và nhịp cộng tu vi.
  // ===========================================================================
  var meditation = null; // { mapId, landName, atLinhNhan, startedAt, lastHp, tuAccum, risky }
  var thienTuMeridianTick = 0;

  function getThienTuAPI() {
    if (typeof window !== 'undefined' && window.GameThienTu) return window.GameThienTu;
    if (typeof global !== 'undefined' && global.GameThienTu) return global.GameThienTu;
    if (typeof require === 'function') { try { return require('./thien-tu.js'); } catch (e) { return null; } }
    return null;
  }

  function isMeditating() { return !!meditation; }

  var MEDITATE_ELEM_COLORS = { moc: '#55d882', thuy: '#7fd4ff', hoa: '#ff9a5c', tho: '#e8c56b', kim: '#e8ecf2' };

  /** Vào chế độ thiền tại điểm Đả Tạo / Linh Nhãn đang đứng. */
  function startMeditation(it) {
    var tt = getThienTuAPI();
    if (!tt || !player || player.hp <= 0) return false;
    tt.ensureState(player);
    var atLinhNhan = !!(it && it.linhNhan);
    var rate = tt.tuRatePerMin(player, currentMapId, atLinhNhan);
    // Đợt ƯU TIÊN (sửa buff 2026-11-23): thiền trong khu phong của mình thì
    // tu vi thổ nạp ×(1 + PEAK_MEDITATE_BUFF) — số tạm, chờ Bui chốt.
    var peakMult = peakMeditateMult();
    var effPerMin = rate.perMin * peakMult;
    meditation = {
      mapId: currentMapId,
      landName: rate.landName,
      atLinhNhan: atLinhNhan,
      startedAt: performance.now(),
      lastHp: player.hp,
      tuAccum: 0,
      risky: tt.thoaHoaRisk(player, currentMapId),
      peakBuff: peakMult > 1
    };
    currentPath = [];
    pendingInteraction = null;
    if (targetMonster) targetMonster = null;
    if (audioAPI) audioAPI.playChime();

    var msg = 'Ngồi thiền tại ' + (rate.landName || 'đây') + ' — hồi linh lực ×' +
      tt.P2A_CONST.MEDITATE_REGEN_MULT;
    if (rate.perMin > 0) {
      msg += ' · thổ nạp ' + tt.ELEM_NAMES[rate.elem] + ' ' + (Math.round(effPerMin * 10) / 10) + ' tu vi/phút';
      if (peakMult > 1) msg += ' (Thiền trong khu phong: +25% tu vi — số tạm)';
    } else if (rate.elem) {
      msg += ' · đất ' + (tt.ELEM_NAMES[rate.elem] || '?') + ' khác hệ: chỉ hồi linh lực';
    }
    if (meditation.risky) {
      msg += ' · CẢNH BÁO linh khí trái hệ: ' + tt.P2A_CONST.THOA_HOA_WARN_SEC + 's nữa tẩu hỏa';
    }
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.refreshHUD();
      window.GameUI.showToast(msg);
    }
    return true;
  }

  /** Ra khỏi chế độ thiền (bấm di chuyển/đánh, trúng đòn, quái aggro, tẩu hỏa...). */
  function stopMeditation(reason) {
    if (!meditation) return false;
    var msgs = {
      move: 'Đứng dậy — ngừng thổ nạp.',
      damage: 'Trúng đòn! Buộc phải đứng dậy.',
      combat: 'Quái đã áp sát — tự đứng dậy.',
      attack: 'Ra đòn — tự đứng dậy.',
      thoahua: 'TẨU HỎA! Kinh mạch rối loạn, phải đứng dậy.',
      map: 'Rời nơi này — ngừng thiền.',
      manual: 'Đứng dậy.'
    };
    meditation = null;
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.showToast) {
      window.GameUI.showToast(msgs[reason] || msgs.manual);
    }
    return true;
  }

  // Danh sách thực thể thế giới
  var fieldMonsters = [];
  var groundDrops = [];
  var floatingTexts = [];
  var projectiles = [];
  var visualEffects = []; // slash, vine snare, telegraphs, etc.

  // Đợt 6 (mục 15): bộ nhớ đệm cài đặt cho các cổng vẽ theo khung hình (tránh đọc kho lưu mỗi khung)
  var _settingsCache = null;
  var _settingsCacheAt = 0;
  function getSettingsCached() {
    var nowMs = Date.now();
    if (!_settingsCache || nowMs - _settingsCacheAt > 500) {
      try { _settingsCache = stateAPI ? stateAPI.loadSettings() : {}; } catch (e) { _settingsCache = {}; }
      _settingsCacheAt = nowMs;
    }
    return _settingsCache || {};
  }

  // Chuyển map fade
  var mapFade = {
    alpha: 0,
    dir: 0, // 1: fade to black, -1: fade to game
    callback: null
  };
  // Yêu cầu chuyển map đến trong lúc đang fade: XẾP HÀNG chờ fade xong rồi chạy,
  // không được nuốt mất (trước đây switchMap bỏ qua lặng lẽ khi alpha > 0 — người
  // chơi bấm cửa/cổng ngay sau khi chuyển cảnh, nhất là máy yếu fade lâu, sẽ thấy
  // "bấm mà không vào được"; bản kiểm thử B6 vấp đúng lỗi này khi tải máy cao).
  var pendingMapSwitch = null;

  // Chống cổng nảy về (hotfix 2026-11-09): sau mỗi lần chuyển map, cổng thoát bị
  // KHÓA cho tới khi (a) qua 1,6 giây kể từ lúc tới nơi VÀ (b) người chơi đã đứng
  // NGOÀI mọi vùng cổng của map mới ít nhất một khung hình. Lý do: các điểm xuất
  // hiện nằm sát vùng cổng quay về (Tông Môn -> Miếu chỉ cách 50px, Đài Truyền
  // Tống chỉ 32-35px) nên người chơi giữ nguyên hướng đi sau khi qua cổng sẽ
  // chạm lại vùng cổng quay về trong chưa đầy nửa giây và bị trả về map cũ.
  // GUIDEFIX (cùng ngày): điều kiện (b) có thêm nhánh "đã dừng hẳn trong vùng
  // cổng" ở chỗ mở khóa — nếu không, người đi theo dẫn đường vào thẳng tâm cổng
  // của Đài Truyền Tống (điểm rơi cách cổng 32-82px) sẽ đứng trong vùng cổng
  // trước khi hết ân hạn và khóa không bao giờ mở, kẹt ngay trong cổng.
  var portalsArmed = true;
  var portalRearmAt = 0;

  // Tài nguyên đồ họa
  var assets = {};
  var assetsLoaded = false;
  var harvestReadyTimes = {};
  // Đợt N1: thời điểm sẵn sàng lại của điểm hành nghề (giây theo Date.now,
  // cùng đồng hồ với GameN1.executeGatherAction — khác harvestReadyTimes
  // dùng performance.now, không dùng chung).
  // Đợt N1FIX (§8.5): hồi chiêu nay LƯU BỀN trong player.n1GatherReadyTimes
  // (save); biến này chỉ còn là dự phòng khi chưa có player/store.
  var n1ReadyTimes = {};

  // Đợt CHARINTEG 2026-11-09: bộ nhân vật Hà Nhân SINH HÌNH đã được duyệt
  // ghép (Idle 8 hướng × 6 khung + Walk 8 hướng × 8 khung, atlas 2048×2048
  // kèm JSON tọa độ ĐO THẬT từ bản đóng gói). Dữ liệu khung nạp riêng dạng
  // JSON; khi dữ liệu chưa về hoặc atlas chưa đúng khổ 2048×2048, bộ máy vẽ
  // tự lùi về sheet cũ — đường cũ giữ nguyên, đảo ngược được.
  // Thứ tự hướng khớp player.dir: 0 nam, 1 đông nam, 2 đông, 3 đông bắc,
  // 4 bắc, 5 tây bắc, 6 tây, 7 tây nam (cùng quy ước hàng atlas của K2).
  var HH_GEN_DIRS = ['south', 'southeast', 'east', 'northeast', 'north', 'northwest', 'west', 'southwest'];
  var HH_GEN_DISPLAY_H = 112; // chiều cao nhân vật trên màn hình — khớp cỡ hình cũ (~111px đo thật)
  var hanhanGenData = { idle: null, walk: null };
  // Đợt COMBAT-RIG (Bui duyệt 2026-11-17): dải động tác kiếm rig Godot —
  // kiếm + bao nướng sẵn trong khung nên lúc phát dải combat thì TẮT lớp
  // phủ vũ khí cầm tay (tránh 2 kiếm chồng nhau). Nạp lười (không chặn
  // màn hình nạp); chưa sẵn sàng thì giữ nguyên hành vi live (vung + phủ).
  var HH_COMBAT_MOVES = ['draw', 'slash_h', 'slash_d', 'thrust', 'chop'];
  var HH_COMBAT_CYCLE = ['slash_h', 'slash_d', 'thrust', 'chop'];
  var HH_COMBAT_STRIP_DUR = 0.45; // khớp hồi chiêu đòn thường 0,45s
  var HH_COMBAT_SHEATHE_DELAY = 2.5; // giây yên sau đòn cuối thì thu kiếm
  var hanhanCombatData = {}; // move -> buildCombatIndex (.dirs/.scaleFromMaster/.charH)
  var hanhanAxeChopData = null; // Đợt AXE: chỉ mục dải rìu chặt củi riêng (axe_<dir>)
  var combatAnim = null; // {move, dir, timer, duration, reverse, axe?}
  var swordDrawn = false;
  // Đợt CHOPWOOD (2026-11-20, lệnh Bui "hình ảnh chặt cây phải làm rõ ràng"):
  // chặt củi KHÔNG phải hái thuốc — một nhát vung dải RÌU (8 khung @10fps)
  // rồi mới nhận Bó Củi đúng khoảnh khắc lưỡi chạm thân (khung 4, ~0,4s).
  var CHOP_SWING_DUR = 0.8;   // 8 khung @10fps của dải rìu
  var CHOP_IMPACT_AT = 0.4;   // khung 4/8: lưỡi chạm thân cây
  var CHOP_SHAKE_MS = 550;    // cây rung sau khi trúng
  var pendingChop = null;     // {node, impactAt} — chờ tới khoảnh khắc trúng
  var chopShakeUntil = {};    // nodeId -> performance.now ms (hết rung)
  var combatMoveIdx = 0;
  var combatLastStripEnd = 0;

  function buildCombatIndex(json, move) {
    if (!json || !Array.isArray(json.frames)) return null;
    var dirs = {};
    for (var ci = 0; ci < json.frames.length; ci++) {
      var fr = json.frames[ci];
      if (!fr || !fr.rect || !fr.pivot) continue;
      var dir = String(fr.strip || '').replace(new RegExp('^' + move + '_'), '');
      if (!dirs[dir]) dirs[dir] = [];
      dirs[dir][fr.index] = {
        x: fr.rect.x, y: fr.rect.y, w: fr.rect.w, h: fr.rect.h,
        px: fr.pivot.x, py: fr.pivot.y, fps: fr.fps || 10,
        // Grip theo toa do atlas (manifest combat) — chi dung cho VFX
        // vet kiem, KHONG dung ve lai kiem (kiem nuong san trong khung).
        gx: (fr.grip && fr.grip.x) || 0, gy: (fr.grip && fr.grip.y) || 0
      };
    }
    return {
      dirs: dirs,
      scaleFromMaster: json.scale_from_master || 1,
      charH: (json.master && json.master.char_height_px) || 440
    };
  }

  function combatDataReady() {
    // Đợt COSTUMEPREP: đang mặc đồng phục thì cổng combat là dữ liệu combat
    // của mã đó (attack + bao + atlas đã nạp); chưa đủ thì không phát dải
    // combat (giữ hành vi live cũ) thay vì vẽ nửa vời.
    if (player && player.outfit && typeof window !== 'undefined' &&
        window.CostumeOutfits && window.CostumeOutfits.isCostumeCode(player.outfit)) {
      return window.CostumeOutfits.combatReady(player.outfit);
    }
    for (var i = 0; i < HH_COMBAT_MOVES.length; i++) {
      var mv = HH_COMBAT_MOVES[i];
      var img = assets['hanhan_combat_' + mv];
      if (!hanhanCombatData[mv] || !img || !img.complete ||
          img.naturalWidth !== 2048 || img.naturalHeight !== 2048) return false;
    }
    return true;
  }

  function isSwordWeaponEquipped() {
    if (!player || !player.equipment || !player.equipment.weapon) return false;
    var wid = equipmentIdOf(player.equipment.weapon);
    return typeof wid === 'string' && wid.indexOf('kiem') === 0;
  }

  // Bắt đầu một dải combat: đòn đầu sau lúc nghỉ thì rút kiếm, các đòn
  // tiếp theo xoay vòng 4 đòn chém/đâm/bổ. Vũ khí không phải kiếm hoặc
  // atlas chưa sẵn sàng thì không làm gì (giữ hành vi live).
  function startCombatStrip() {
    if (!isSwordWeaponEquipped() || !combatDataReady()) return;
    var move;
    if (combatAnim && combatAnim.move === 'draw' && combatAnim.reverse) {
      swordDrawn = true; // đang thu kiếm thì đánh tiếp: chém luôn
      move = HH_COMBAT_CYCLE[combatMoveIdx++ % HH_COMBAT_CYCLE.length];
    } else if (!swordDrawn) {
      move = 'draw';
      swordDrawn = true;
    } else {
      move = HH_COMBAT_CYCLE[combatMoveIdx++ % HH_COMBAT_CYCLE.length];
    }
    combatAnim = { move: move, dir: player.dir || 0,
      timer: HH_COMBAT_STRIP_DUR, duration: HH_COMBAT_STRIP_DUR, reverse: false };
  }

  // Cập nhật dải combat mỗi khung; yên quá lâu sau đòn cuối thì thu kiếm
  // bằng cách chạy ngược dải rút (không có dải thu riêng).
  function updateCombatAnim(dt) {
    if (combatAnim) {
      combatAnim.timer -= dt;
      if (combatAnim.timer <= 0) {
        if (combatAnim.reverse) swordDrawn = false;
        combatAnim = null;
        combatLastStripEnd = performance.now();
      }
      return;
    }
    if (swordDrawn && combatDataReady() &&
        performance.now() - combatLastStripEnd > HH_COMBAT_SHEATHE_DELAY * 1000) {
      combatAnim = { move: 'draw', dir: player.dir || 0,
        timer: HH_COMBAT_STRIP_DUR, duration: HH_COMBAT_STRIP_DUR, reverse: true };
    }
  }

  // Nhiệm vụ chặt củi đang mở không? (bước 'chop' của Mở Đầu, sau khi đã
  // nói chuyện Linh Nhi — getQuestTargetInfo đã gộp đủ điều kiện đó.)
  function isChopQuestActive() {
    try {
      var qt = getQuestTargetInfo();
      return !!(qt && qt.stepId === 'modau_chop');
    } catch (e) { return false; }
  }

  // Tiến độ bó củi: {chopped, target} — target đọc từ mo-dau (CHOP_TARGET),
  // lùi về 3 khi API chưa sẵn (không bịa số khác).
  function chopProgress() {
    var target = 3;
    try {
      var md = getMoDauAPI();
      if (md && md.CONSTANTS && typeof md.CONSTANTS.CHOP_TARGET === 'number') target = md.CONSTANTS.CHOP_TARGET;
    } catch (e) {}
    var chopped = 0;
    try {
      if (player && player.moDau && player.moDau.progress && typeof player.moDau.progress.chopped === 'number') chopped = player.moDau.progress.chopped;
    } catch (e) {}
    return { chopped: chopped, target: target };
  }

  function chopDataReady() {
    // Đợt AXE: chặt củi dùng atlas rìu riêng (hanhan-chop-axe-v1), KHÔNG
    // dùng dải chop combat nữa — dải đó giữ nguyên cho vòng đòn đánh quái.
    // Rìu chưa nạp thì nơi gọi lùi về hái tức thời cũ.
    var aImg = assets['hanhan_chop_axe'];
    return !!(hanhanAxeChopData && aImg && aImg.complete &&
      aImg.naturalWidth === 2048 && aImg.naturalHeight === 2048);
  }

  // Bắt đầu một nhát chặt vào node củi: quay mặt về cây, phát dải RÌU
  // (combatAnim với cờ axe — đường vẽ dùng atlas rìu riêng, không qua
  // startCombatStrip, không đòi vũ khí, không chạm dải chop combat).
  // Trả false khi chưa phát được (atlas rìu chưa nạp / đang vung nhát khác)
  // để nơi gọi lùi về hái tức thời cũ.
  function startChopSwing(node, nowSec) {
    if (!node || pendingChop || !chopDataReady()) return false;
    player.dir = getDirFromVelocity(node.x - player.x, node.y - player.y);
    harvestReadyTimes[node.id] = nowSec + (node.respawnSec || 90);
    if (!player.stats) player.stats = { playSec: 0, kills: 0, bossKills: 0, harvests: 0, refines: 0 };
    player.stats.harvests = (player.stats.harvests || 0) + 1;
    combatAnim = { move: 'chop', dir: player.dir || 0,
      timer: CHOP_SWING_DUR, duration: CHOP_SWING_DUR, reverse: false, axe: true };
    pendingChop = { node: node, impactAt: performance.now() + CHOP_IMPACT_AT * 1000 };
    return true;
  }

  // Vụn gỗ bay + vòng chấn động tại thân cây, đúng khoảnh khắc trúng.
  // Tái dùng visualEffects 'burst'/'ring' sẵn có, màu hệ Thổ (vàng nâu gỗ).
  function spawnWoodChips(node) {
    var hx = node.x, hy = node.y - 60; // điểm lưỡi chạm thân (giữa thân cây)
    var lang = fxLang('tho');
    var parts = [];
    for (var i = 0; i < 12; i++) {
      var a = (i / 12) * Math.PI * 2 + (i % 4) * 0.21;
      var sp = 50 + (i % 3) * 24;
      parts.push({ x: hx, y: hy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 22,
        size: 1.8 + (i % 3) * 0.8, drag: 3.4 });
    }
    visualEffects.push({ kind: 'burst', elem: 'tho', lang: lang, x: hx, y: hy,
      timer: 0.34, duration: 0.34, particles: parts });
    visualEffects.push({ kind: 'ring', elem: 'tho', lang: lang, x: node.x, y: node.y,
      timer: 0.32, duration: 0.32, maxR: 34, ground: true });
  }

  // Thu hoạch Bó Củi đúng khoảnh khắc trúng — sao y nhánh bo-cui của
  // executeHarvestNode (cộng túi, chữ nổi, việc ngày, đẩy bước Mở Đầu, âm
  // thanh, HUD), chỉ khác là chạy trễ 0,4s sau khi vung thay vì nhận ngay.
  function finishChopHarvest(node) {
    if (stateAPI) stateAPI.addItemToBag(player, 'bo-cui', 1);
    spawnFloatingText('+1 Bó Củi', player.x, player.y - 35, '#7ce898');
    if (typeof window !== 'undefined' && window.GameHoatDong) window.GameHoatDong.note(player, 'herb');
    if (audioAPI) audioAPI.playPickup();
    if (typeof window !== 'undefined' && window.GameUI) window.GameUI.refreshHUD();
    var mdChop = getMoDauAPI();
    if (mdChop) {
      var chopEv = mdChop.onEvent(player, 'chop');
      if (chopEv && chopEv.advanced) {
        var chopTarget = getQuestTargetInfo();
        modauChime();
        modauToast('Nhiệm vụ mới: ' + (chopTarget && chopTarget.title ? chopTarget.title : 'Bán Củi Ở Chợ'));
        if (stateAPI) stateAPI.savePlayer(player);
        modauRefreshHUD();
      }
    }
  }

  // Mỗi khung (gọi cạnh updateCombatAnim): tới giờ trúng thì rung cây,
  // bắn vụn gỗ, rồi mới thu hoạch. Chết/gục hoặc đổi map giữa chừng thì
  // hủy nhát (không nhận củi khống).
  function updateChopSwing() {
    if (!pendingChop) return;
    if (!player || player.hp <= 0) { pendingChop = null; return; }
    if (performance.now() < pendingChop.impactAt) return;
    var node = pendingChop.node;
    pendingChop = null;
    var stillHere = false;
    if (mapData && mapData.harvestNodes) {
      for (var i = 0; i < mapData.harvestNodes.length; i++) {
        if (mapData.harvestNodes[i].id === node.id) { stillHere = true; break; }
      }
    }
    if (!stillHere) return;
    chopShakeUntil[node.id] = performance.now() + CHOP_SHAKE_MS;
    spawnWoodChips(node);
    finishChopHarvest(node);
  }
  var genFrameDest = null; // hộp đích của khung sinh hình vừa vẽ xong (lớp kiếm trang bị bám theo)
  var hanhanGenHat = null; // Đợt HATLAYER: dữ liệu lớp nón cho bộ sinh hình

  function buildGenIndex(json) {
    if (!json || !Array.isArray(json.frames)) return null;
    var dirs = {};
    for (var gi = 0; gi < json.frames.length; gi++) {
      var fr = json.frames[gi];
      if (!fr || !fr.rect || !fr.pivot) continue;
      var dir = String(fr.strip || '').replace(/^(idle|walk)_/, '');
      if (!dirs[dir]) dirs[dir] = [];
      dirs[dir][fr.index] = {
        x: fr.rect.x, y: fr.rect.y, w: fr.rect.w, h: fr.rect.h,
        px: fr.pivot.x, py: fr.pivot.y, fps: fr.fps || 6
      };
    }
    return {
      dirs: dirs,
      scaleFromMaster: json.scale_from_master || 1,
      charH: (json.master && json.master.char_height_px) || 440
    };
  }

  // Vẽ MỘT khung của bộ sinh hình: kích thước đích suy từ hình chữ nhật thật
  // nằm trong bitmap ĐÃ NẠP (đúng luật npcfix — không ép hộp theo số khai
  // báo ngoài), neo pivot (điểm chạm đất của khung) trùng đúng điểm chân
  // (player.x, player.y). Trả false khi bộ sinh hình chưa sẵn sàng để nơi
  // gọi lùi về đường vẽ cũ.
  function drawGenFrame(img, data, dirName, frameIdx, alpha) {
    if (!img || !img.complete || !data) return false;
    if (img.naturalWidth !== 2048 || img.naturalHeight !== 2048) return false;
    var frames = data.dirs[dirName];
    if (!frames || !frames.length) return false;
    var f = frames[frameIdx % frames.length];
    if (!f) return false;
    if (!(f.w > 0 && f.h > 0) || f.x < 0 || f.y < 0 ||
        f.x + f.w > img.naturalWidth || f.y + f.h > img.naturalHeight) return false;
    if (!isFinite(f.px) || !isFinite(f.py)) return false;
    var k = HH_GEN_DISPLAY_H / (data.charH * data.scaleFromMaster);
    genFrameDest = {
      // Đợt KIẾP VÂN vòng 2/3: trừ playerLiftY — nhân vật bay lên trong pha
      // kết độ kiếp; playerLiftY là 0 ngoài cảnh độ kiếp nên không đổi
      // hành vi thường ngày. Lớp kiếm GRIPFIX bám theo genFrameDest này
      // nên tự nhấc theo thân.
      x: player.x - f.px * k, y: player.y - playerLiftY - f.py * k, w: f.w * k, h: f.h * k
    };
    if (typeof alpha === 'number' && alpha < 1) {
      ctx.save();
      ctx.globalAlpha *= Math.max(0, Math.min(1, alpha));
      ctx.drawImage(img, f.x, f.y, f.w, f.h,
        genFrameDest.x, genFrameDest.y, genFrameDest.w, genFrameDest.h);
      ctx.restore();
    } else {
      ctx.drawImage(img, f.x, f.y, f.w, f.h,
        genFrameDest.x, genFrameDest.y, genFrameDest.w, genFrameDest.h);
    }
    return f;
  }

  // Đợt COSTUMEPREP: vẽ 1 khung đồng phục — chọn ĐÚNG atlas theo
  // frame.atlas rồi mới gọi drawGenFrame (drawGenFrame chỉ nhận 1 ảnh).
  // Trả false khi mã chưa nạp đủ để nơi gọi lùi về Hà Nhân.
  function drawCostumeFrame(code, mode, sub, dirName, frameIdx) {
    var CO = (typeof window !== 'undefined') ? window.CostumeOutfits : null;
    if (!CO) return false;
    var got = CO.frameFor(code, mode, sub, dirName, frameIdx);
    if (!got || !got.img) return false;
    var data = CO.getData(code, mode, sub);
    if (!data) return false;
    return drawGenFrame(got.img, data, dirName, frameIdx);
  }

  // Đợt ONLINE chặng 1: vẽ 1 khung sinh hình tại tọa độ bất kỳ (cho người
  // chơi khác) — cùng phép tính pivot như drawGenFrame, chỉ khác neo tại
  // (px, py) thay vì (player.x, player.y). Trả false khi chưa sẵn sàng.
  function drawGenFrameAt(img, data, dirName, frameIdx, px, py) {
    if (!img || !img.complete || !data) return false;
    if (img.naturalWidth !== 2048 || img.naturalHeight !== 2048) return false;
    var frames = data.dirs[dirName];
    if (!frames || !frames.length) return false;
    var f = frames[frameIdx % frames.length];
    if (!f) return false;
    if (!(f.w > 0 && f.h > 0) || f.x < 0 || f.y < 0 ||
        f.x + f.w > img.naturalWidth || f.y + f.h > img.naturalHeight) return false;
    if (!isFinite(f.px) || !isFinite(f.py)) return false;
    var k = HH_GEN_DISPLAY_H / (data.charH * data.scaleFromMaster);
    ctx.drawImage(img, f.x, f.y, f.w, f.h, px - f.px * k, py - f.py * k, f.w * k, f.h * k);
    return f;
  }

  // Đợt ONLINE chặng 1: vẽ một người chơi khác (hình Hà Nhân + tên trên đầu).
  // Chặng 1 chưa vẽ theo đồng phục riêng của từng người (chặng 2 mới nối
  // costume lazy-load). Vẽ trong try/catch: lỗi vẽ người khác không bao giờ
  // được làm chết vòng lặp game.
  function drawRemoteFigure(r) {
    try {
      if (!r || typeof r.x !== 'number' || typeof r.y !== 'number') return;
      var dirName = HH_GEN_DIRS[(r.dir || 0) % 8];
      var st = remoteAnimState[r.id] || (remoteAnimState[r.id] = { x: r.x, y: r.y, walkDist: 0 });
      var moved = Math.hypot(r.x - st.x, r.y - st.y);
      st.walkDist += moved;
      st.x = r.x; st.y = r.y;
      var moving = moved > 0.5;
      ctx.save();
      ctx.fillStyle = 'rgba(10, 15, 10, 0.35)';
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, 26, 8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      var drawn = false;
      if (moving && hanhanGenData.walk && assets.hanhan_gen_walk) {
        var wFrames = hanhanGenData.walk.dirs[dirName];
        if (wFrames && wFrames.length) {
          var wIdx = Math.floor(st.walkDist / WALK_CYCLE_DIST * wFrames.length) % wFrames.length;
          drawn = !!drawGenFrameAt(assets.hanhan_gen_walk, hanhanGenData.walk, dirName, wIdx, r.x, r.y);
        }
      }
      if (!drawn && hanhanGenData.idle && assets.hanhan_gen_idle) {
        var iFrames = hanhanGenData.idle.dirs[dirName];
        if (iFrames && iFrames.length) {
          var iFps = (iFrames[0] && iFrames[0].fps) || 6;
          var iIdx = Math.floor(performance.now() / 1000 * iFps) % iFrames.length;
          drawn = !!drawGenFrameAt(assets.hanhan_gen_idle, hanhanGenData.idle, dirName, iIdx, r.x, r.y);
        }
      }
      if (!drawn && assets.hanhan_idle && assets.hanhan_idle.complete) {
        ctx.drawImage(assets.hanhan_idle, 0, (r.dir || 0) * 120, 96, 120, r.x - 48, r.y - 118, 96, 120);
      }
      ctx.save();
      ctx.font = 'bold 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
      ctx.strokeText(r.name || '?', r.x, r.y - 122);
      ctx.fillStyle = '#9fe8ff';
      ctx.fillText(r.name || '?', r.x, r.y - 122);
      ctx.restore();
    } catch (e) { /* không để lỗi vẽ người khác giết vòng lặp */ }
  }

  // Vẽ nội suy song tuyến tính theo (góc hướng liên tục × pha khung liên
  // tục): tối đa 4 sprite kề (2 hướng × 2 khung) được trộn đúng trọng số.
  // Khung trội vẽ CUỐI ở độ mờ 1; các khung phụ vẽ phía sau với alpha
  // tỉ lệ trọng số nên mặt/thân không bị bóng đôi, chỉ mép tay chân và
  // áo choàng còn vệt chuyển động mờ — đọc thành motion blur ngắn.
  // Trả khung/hướng trội để nón + kiếm bám theo.
  function drawGenFrameSmooth(img, data, phase) {
    if (!img || !img.complete || !data || !data.dirs) return null;
    var baseFrames = data.dirs[HH_GEN_DIRS[(player.dir || 0) % 8]];
    if (!baseFrames || !baseFrames.length) return null;
    var heading = (smoothHeading === null || !isFinite(smoothHeading))
      ? Math.atan2(DIR_VECTORS[(player.dir || 0) % 8].y, DIR_VECTORS[(player.dir || 0) % 8].x)
      : smoothHeading;
    var dirFloat = ((Math.PI / 2 - heading) / (Math.PI / 4)) % 8;
    if (dirFloat < 0) dirFloat += 8;
    var d0 = Math.floor(dirFloat) % 8;
    var d1 = (d0 + 1) % 8;
    var dtDir = dirFloat - Math.floor(dirFloat);
    var count = baseFrames.length;
    var phaseMod = ((phase % count) + count) % count;
    var f0 = Math.floor(phaseMod) % count;
    var f1 = (f0 + 1) % count;
    var dtFrame = phaseMod - Math.floor(phaseMod);
    var cells = [
      { dir: d0, frame: f0, w: (1 - dtDir) * (1 - dtFrame) },
      { dir: d0, frame: f1, w: (1 - dtDir) * dtFrame },
      { dir: d1, frame: f0, w: dtDir * (1 - dtFrame) },
      { dir: d1, frame: f1, w: dtDir * dtFrame }
    ].filter(function (c) { return c.w > 0.003; });
    cells.sort(function (a, b) { return a.w - b.w; });
    var maxWeight = cells.length ? cells[cells.length - 1].w : 1;
    var dominant = null;
    for (var ci = 0; ci < cells.length; ci++) {
      var cell = cells[ci];
      var dirName = HH_GEN_DIRS[cell.dir];
      var isDominant = ci === cells.length - 1;
      var alpha = isDominant ? 1 : 0.55 * cell.w / maxWeight;
      var f = drawGenFrame(img, data, dirName, cell.frame, alpha);
      if (!f) return dominant;
      if (isDominant) {
        dominant = {
          f: f, dirName: dirName, frameIdx: cell.frame,
          dest: { x: genFrameDest.x, y: genFrameDest.y, w: genFrameDest.w, h: genFrameDest.h }
        };
      }
    }
    if (dominant) genFrameDest = dominant.dest;
    return dominant;
  }

  // Đợt JOYFIX 2026-11-09: LỚP KIẾM TRANG BỊ CẦM TAY cho nhân vật.
  // Triệu chứng người chơi báo: trang bị kiếm mà nhân vật không cầm kiếm —
  // đường vẽ cũ lẫn bộ sinh hình đều không có lớp vũ khí (khung gốc tay không).
  // Vẽ icon THẬT của món vũ khí đang trang bị (ô icon trong assets/art/
  // icons-sheet.png — cùng tài sản game dùng cho túi đồ) tại vị trí bàn tay.
  // Không trang bị vũ khí -> không vẽ gì. Lớp này chỉ chạy ở nhánh đứng yên/
  // đi bộ thường; nhánh diễn tung chiêu Thái Cực (K2) trả về sớm ở trên nên
  // không bị đụng.
  //
  // Đợt GRIPFIX 2026-11-09: người chơi phán "tay nhân vật phải NẮM kiếm" —
  // bản JOYFIX mới đặt icon cạnh tay nên kiếm trông như dán/lơ lửng. Bản này
  // đo lại toàn bộ theo số thật (tools/build-grip-data.py):
  //  - Điểm nắm TRONG icon tính riêng từng món (giữa chuôi thật, không phải
  //    đốc kiếm như bản cũ) + góc trục lưỡi riêng từng icon; góc xoay suy ra
  //    từ góc lưỡi đích theo hướng mặt trừ góc trục icon — cổ tay, chuôi và
  //    lưỡi thành một đường thẳng, lưỡi chúc xuống theo hướng nhân vật.
  //  - Tỉ lệ icon 1.0 (bản cũ 1.7 làm chuôi to gấp đôi nắm tay thật ~7px).
  //  - Vị trí nắm tay ĐO TRÊN TỪNG KHUNG (assets/chars/hanhan-gen-grip-v1.json:
  //    tâm + hộp nắm tay phải/chắp sau lưng cho đủ 112 khung idle+walk) —
  //    kiếm bám tay khi tay vung theo bước đi, không trượt như neo tĩnh cũ;
  //    khung nào tay bị áo choàng che hẳn thì ẩn kiếm (đúng chiều sâu).
  //  - Sau khi vẽ kiếm, vẽ LẠI vùng nắm tay của chính khung nhân vật lên
  //    trên chuôi: nắm tay che đoạn chuôi nằm trong tay nên đọc đúng là tay
  //    đang nắm chặt chuôi ( đốc + lưỡi ló hai đầu nắm tay).
  // Thiếu dữ liệu grip (nạp hỏng) thì lùi về neo tĩnh của JOYFIX với toán
  // nắm mới — hành vi an toàn, không vỡ hình.
  var HH_WEAPON_SCALE = 1.0;
  var HH_WEAPON_ICON = {
    'kiem-de-tu': { gx: 7.6, gy: 25.5, axis: -49.9 },
    'kiem-sat': { gx: 5.9, gy: 24.3, axis: -42.2 },
    'kiem-go': { gx: 6.7, gy: 25.3, axis: -47.4 },
    'dao-cui-cu': { gx: 6.2, gy: 23.4, axis: -38.9 },
    'gay-co-thu': { gx: 15.7, gy: 15.0, axis: -48.6 }
  };
  var HH_WEAPON_ICON_DEFAULT = { gx: 8, gy: 25, axis: -47 };
  // Góc lưỡi đích trên màn hình theo hướng mặt (độ, 0 = hướng đông, chiều
  // kim đồng hồ): lưỡi treo chúc xuống, hơi nghiêng về phía nhân vật nhìn.
  var HH_WEAPON_BLADE = {
    south: 72, southeast: 62, east: 68, northeast: 78,
    north: 84, northwest: 96, west: 112, southwest: 118
  };
  // Đợt FIX C (WALK-MERGE 2026-11-13): lớp kiếm cầm tay vẽ từ hình riêng
  // sword_hand_v1.png (414×2160, điểm nắm đo thật (206,1672)) — lưỡi to
  // bản, đốc vàng chạm trổ, tua đỏ theo đúng ảnh mẫu của Bui. Chỉ dùng cho
  // vũ khí họ kiếm (id bắt đầu bằng 'kiem-'); dao/gậy giữ đường icon cũ.
  // Hiển thị 90px (Bui chốt 2026-11-17, từ 150) — nhân vật cao 112px.
  // Góc xoay canvas (độ, dương = chiều kim đồng hồ)
  // theo bảng tránh mặt đã kiểm trên khung thật: lưỡi nghiêng ra ngoài,
  // không che mặt (south/southwest từ ART-GATE v1–v3, giữ nguyên).
  // Đợt GRIPFIX2 2026-11-15: 6 hướng còn lại để 0° nên lưỡi dựng đứng
  // xuyên qua/ghé sát đầu (đã soi đủ 112 khung idle+walk phủ điểm nắm) —
  // cho cả 6 hướng nghiêng ra ngoài theo phía tay (đông/tây nghiêng về
  // phía trước mặt), cùng phía tay khi nghỉ và khi đi nên không lật
  // phía lúc bắt đầu/dừng đi; cỡ kiếm giữ nguyên.
  var HH_SWORD_DISPLAY = 90;
  var HH_SWORD_GRIP = [206, 1672];
  var HH_SWORD_ANGLE = {
    south: -35, southwest: 25, north: -35, northwest: 35,
    southeast: -35, east: 35, west: -35, northeast: 35
  };
  var HH_HAND_GEN_IDLE = {
    south: [0.14, 0.70], southeast: [0.22, 0.71], east: [0.42, 0.72], northeast: [0.47, 0.68],
    north: [0.50, 0.68], northwest: [0.52, 0.68], west: [0.60, 0.72], southwest: [0.80, 0.71]
  };
  var HH_HAND_GEN_WALK = {
    south: [0.85, 0.64], southeast: [0.80, 0.55], east: [0.68, 0.55], northeast: [0.30, 0.60],
    north: [0.47, 0.62], northwest: [0.52, 0.63], west: [0.14, 0.60], southwest: [0.10, 0.60]
  };
  var HH_HAND_OLD = {
    south: [0.27, 0.62], southeast: [0.30, 0.62], east: [0.46, 0.62], northeast: [0.50, 0.58],
    north: [0.50, 0.58], northwest: [0.50, 0.58], west: [0.54, 0.62], southwest: [0.73, 0.62]
  };
  var hanhanGrip = null; // Đợt GRIPFIX: dữ liệu nắm tay đo từng khung

  function drawHeldWeapon(dest, dirName, handTable, gripCtx) {
    if (!dest || !player || !player.equipment || !player.equipment.weapon) return;
    var sheet = assets.icons_sheet;
    if (!sheet || !sheet.complete || !sheet.naturalWidth) return;
    var def = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS[equipmentIdOf(player.equipment.weapon)] : null;
    if (!def || typeof def.iconCol !== 'number' || typeof def.iconRow !== 'number') return;
    var icon = HH_WEAPON_ICON[equipmentIdOf(player.equipment.weapon)] || HH_WEAPON_ICON_DEFAULT;
    var blade = HH_WEAPON_BLADE[dirName];
    if (typeof blade !== 'number') return;
    // Đợt SWINGFIX: đang trong nhịp vung đòn thường thì góc lưỡi đi theo
    // đường vung (lên gối → ra đòn → thu) quanh ĐÚNG điểm nắm của khung —
    // cổ tay, chuôi, lưỡi vẫn một đường thẳng, vá nắm tay vẫn phủ chuôi.
    if (basicSwing) blade = swingBladeAngle(dirName, blade);
    var rot = (blade - icon.axis) * Math.PI / 180;
    var s = HH_WEAPON_SCALE;

    // Đường GRIPFIX: có dữ liệu nắm của đúng khung đang vẽ.
    var entry = null;
    if (gripCtx && hanhanGrip && hanhanGrip.gen && gripCtx.f) {
      var per = hanhanGrip.gen[gripCtx.mode] && hanhanGrip.gen[gripCtx.mode][dirName];
      if (per && per.length) entry = per[gripCtx.frameIdx % per.length];
    }
    if (entry) {
      // Tay bị che hẳn trong khung này -> kiếm cũng khuất; NGOẠI LỆ duy
      // nhất của SWINGFIX: đang giữa nhịp vung thì cánh tay đã đưa ra
      // khỏi áo choàng để ra đòn nên kiếm vẫn hiện (chỉ trong 0,26 giây
      // của nhịp vung; lúc nghỉ luật ẩn của GRIPFIX giữ nguyên tuyệt đối).
      if (entry.hidden && !basicSwing) return;
      if (!(entry.cx > 0) || !(gripCtx.f.w > 0)) entry = null;
    }
    if (entry) {
      var k = dest.w / gripCtx.f.w;
      var hx = dest.x + entry.cx * k;
      var hy = dest.y + entry.cy * k;
      lastGripWorld = { x: hx, y: hy, dirName: dirName };
      // Đợt FIX C: vũ khí họ kiếm vẽ bằng hình kiếm riêng; kiếm chưa nạp
      // xong thì lùi về đường icon, không vỡ hình. Vá nắm tay phía dưới
      // chạy chung cho cả hai đường vẽ.
      var swordImg = assets.sword_hand;
      var wid = equipmentIdOf(player.equipment.weapon);
      var useBigSword = swordImg && swordImg.complete && swordImg.naturalWidth > 0 &&
        typeof wid === 'string' && wid.indexOf('kiem') === 0;
      ctx.save();
      ctx.translate(hx, hy);
      if (useBigSword) {
        var baseRot = (typeof HH_SWORD_ANGLE[dirName] === 'number') ? HH_SWORD_ANGLE[dirName] : 0;
        var rotDeg = baseRot;
        if (basicSwing) {
          // Nhịp vung SWINGFIX chạy trong không gian góc lưỡi màn hình
          // (0 = hướng đông, chiều kim đồng hồ); lưỡi kiếm dọc (mũi lên)
          // ứng với góc lưỡi -90, cộng thêm góc nghiêng nghỉ của hướng.
          rotDeg = swingBladeAngle(dirName, -90 + baseRot) + 90;
        }
        ctx.rotate(rotDeg * Math.PI / 180);
        var sc = HH_SWORD_DISPLAY / swordImg.naturalHeight;
        ctx.drawImage(swordImg,
          -HH_SWORD_GRIP[0] * sc, -HH_SWORD_GRIP[1] * sc,
          swordImg.naturalWidth * sc, HH_SWORD_DISPLAY);
      } else {
        ctx.rotate(rot);
        ctx.drawImage(sheet, def.iconCol * 32, def.iconRow * 32, 32, 32,
          -icon.gx * s, -icon.gy * s, 32 * s, 32 * s);
      }
      ctx.restore();
      // Vá nắm tay: vẽ lại đúng vùng nắm tay của khung nhân vật lên trên
      // chuôi — nắm tay che đoạn chuôi trong tay, đọc thành nắm thật.
      var f = gripCtx.f;
      var pad = 2;
      var sx = Math.max(f.x, f.x + entry.x0 - pad);
      var sy = Math.max(f.y, f.y + entry.y0 - pad);
      var sx2 = Math.min(f.x + f.w, f.x + entry.x1 + pad);
      var sy2 = Math.min(f.y + f.h, f.y + entry.y1 + pad);
      if (sx2 > sx && sy2 > sy) {
        ctx.drawImage(gripCtx.img, sx, sy, sx2 - sx, sy2 - sy,
          dest.x + (sx - f.x) * k, dest.y + (sy - f.y) * k,
          (sx2 - sx) * k, (sy2 - sy) * k);
      }
      return;
    }

    // Đường dự phòng (sheet cũ / thiếu dữ liệu grip): neo tĩnh JOYFIX nhưng
    // dùng điểm nắm trong icon + góc lưỡi + tỉ lệ của GRIPFIX.
    var anchor = handTable ? handTable[dirName] : null;
    if (!anchor) return;
    var ax = dest.x + anchor[0] * dest.w;
    var ay = dest.y + anchor[1] * dest.h;
    lastGripWorld = { x: ax, y: ay, dirName: dirName };
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(rot);
    ctx.drawImage(sheet, def.iconCol * 32, def.iconRow * 32, 32, 32,
      -icon.gx * s, -icon.gy * s, 32 * s, 32 * s);
    ctx.restore();
  }

  function buildGenHatIndex(json) {
    if (!json || !json.sprites || !json.frames || !json.size) return null;
    if (!(json.size.w > 0 && json.size.h > 0)) return null;
    return { w: json.size.w, h: json.size.h, sprites: json.sprites, frames: json.frames };
  }

  // Đợt HATLAYER: vẽ lớp nón trang bị phủ lên khung sinh hình VỪA vẽ.
  // Sprite nón trích từ các dải "có nón" của chính đợt sản xuất (không
  // sinh hình mới); vị trí neo theo ĐẦU của đúng khung đang vẽ: gói dữ
  // liệu mang sẵn, cho từng khung, điểm neo đầu (ax, ay — tọa độ cục bộ
  // của khung nhân vật) đo thật từ hình khung, và điểm ngồi của nón
  // (seat) trong sprite. Cùng hệ số tỉ lệ k và cùng neo pivot với khung
  // nhân vật nên nón bám đầu ở mọi hướng/khung; thiếu dữ liệu thì bỏ qua
  // lặng lẽ (đầu trần như hành vi đã duyệt của CHARINTEG).
  function drawGenHat(img, mode, dirName, frameIdx, f, data) {
    var hat = hanhanGenHat;
    if (!hat || !img || !img.complete || !f || !data) return false;
    if (img.naturalWidth !== hat.w || img.naturalHeight !== hat.h) return false;
    var per = hat.frames[mode] && hat.frames[mode][dirName];
    if (!per || !per.length) return false;
    var e = per[frameIdx % per.length];
    if (!e) return false;
    var spr = hat.sprites[e.sprite];
    if (!spr || !spr.rect || !spr.seat) return false;
    var r = spr.rect;
    if (!(r.w > 0 && r.h > 0) || r.x < 0 || r.y < 0 ||
        r.x + r.w > img.naturalWidth || r.y + r.h > img.naturalHeight) return false;
    if (!isFinite(e.ax) || !isFinite(e.ay) || !isFinite(spr.seat.x) || !isFinite(spr.seat.y)) return false;
    var k = HH_GEN_DISPLAY_H / (data.charH * data.scaleFromMaster);
    ctx.drawImage(img, r.x, r.y, r.w, r.h,
      player.x - f.px * k + (e.ax - spr.seat.x) * k,
      player.y - playerLiftY - f.py * k + (e.ay - spr.seat.y) * k,
      r.w * k, r.h * k);
    return true;
  }

  function preloadAssets(callback) {
    if (typeof Image === 'undefined') {
      if (callback) callback();
      return;
    }

    var urls = [
      // HERB-CODE: sprite linh dược (gói hình thật, CHƯA NGHIỆM THU) —
      // khổ/pivot/neo đọc từ manifest. Sprite luống herb-plot-tongmon.png
      // không nạp vì mã không vẽ (luống đã có trong tranh nền).
      'assets/art/herb/herb-garden-s1.png',
      'assets/art/herb/herb-garden-s2.png',
      'assets/art/herb/herb-garden-s3.png',
      'assets/art/herb/herb-garden-ready.png',
      // HERB-GRID (phán của Bui "chia cây đều vào luống"): cây đơn vẽ theo
      // lưới trong manifest (mục grids), thay cụm cây mỗi luống.
      'assets/art/herb/herb-single-s1.png',
      'assets/art/herb/herb-single-s2.png',
      'assets/art/herb/herb-single-s3.png',
      'assets/art/herb/herb-single-ready.png',
      'assets/art/herb/herb-wild-s1.png',
      'assets/art/herb/herb-wild-s2.png',
      'assets/art/herb/herb-wild-s3.png',
      'assets/art/herb/herb-wild-ready.png',
      // REALHERB 2026-12-26: ảnh cây thảo dược thật cho điểm hái dại
      // ngoài Tông Môn/Miếu Hoang (Sơn Cốc, Rừng Độc...), vẽ đung đưa
      // theo lát trong drawHerbPlant; thiếu ảnh thì lùi về vẽ thủ tục.
      'assets/art/herb-la-thanh-tuy-real-v2.png',
      'assets/art/herb-linh-chi-rung-real-v2.png',
      'assets/chars/hanhan-idle.png',
      'assets/chars/hanhan-walk.png',
      'assets/chars/hanhan-gen-idle-v2.png',
      'assets/chars/hanhan-gen-walk-v2.png',
      'assets/chars/hanhan-gen-hat-v2.png',
      // Đợt FIX C (WALK-MERGE): kiếm cầm tay vẽ từ hình riêng — lưỡi to bản,
      // đốc vàng chạm trổ, tua đỏ, điểm nắm đo thật (206,1672) trên 414×2160.
      'assets/chars/sword_hand_v1.png',
      'assets/chars/hanhan-face.png',
      // Đợt P2J: 25 chân dung tạo nhân vật (CHƯA NGHIỆM THU) — nạp cùng
      // các tài sản khác để avatar HUD/bảng nhân vật không chớp hình.
      // Bảng chọn ở màn khởi đầu đã nạp trước qua thẻ <img> nên thường
      // đã nằm trong đệm trình duyệt khi tới đây.
      'assets/portraits/F01.png',
      'assets/portraits/F02.png',
      'assets/portraits/F03.png',
      'assets/portraits/F04.png',
      'assets/portraits/F05.png',
      'assets/portraits/F06.png',
      'assets/portraits/F07.png',
      'assets/portraits/F08.png',
      'assets/portraits/F09.png',
      'assets/portraits/F10.png',
      'assets/portraits/F11.png',
      'assets/portraits/F12.png',
      'assets/portraits/F13.png',
      'assets/portraits/F14.png',
      'assets/portraits/F15.png',
      'assets/portraits/M01.png',
      'assets/portraits/M02.png',
      'assets/portraits/M03.png',
      'assets/portraits/M04.png',
      'assets/portraits/M05.png',
      'assets/portraits/M06.png',
      'assets/portraits/M07.png',
      'assets/portraits/M08.png',
      'assets/portraits/M09.png',
      'assets/portraits/M10.png',
      'assets/chars/thaotinh-sheet.png',
      'assets/chars/nhenxanh-sheet.png',
      'assets/chars/cothuye-sheet.png',
      'assets/art/icons-sheet.png',
      'assets/chars/hanhan-thaicuc-atlas.png',
      'assets/chars/fx-thaicuc-yinyang.png',
      // FIXSMALL-3: 11 tệp vòng 3 dưới đây ĐÃ GỠ khỏi danh sách nạp — tệp
      // chưa từng có trong cây deploy nên mỗi lần mở game là 11 lỗi 404 +
      // 11 dòng console.error, trong khi mọi chỗ vẽ đều đã có đường lùi
      // (kiểm naturalWidth > 0; mây kiếp vân vẽ thủ tục, tia/cung/bùng
      // nổ/sương bỏ qua). Tệp gốc có trong cây đợt kiepvan3 (CHƯA NGHIỆM
      // THU) — khi nào Bui duyệt hình thì thêm lại đúng 11 dòng này +
      // 11 bí danh bên dưới, không cần sửa code vẽ.
      // (đã gỡ: fx-kiep-van-1/2/3, fx-kiep-suong, fx-loi-kiep-1..4,
      //  fx-cung-dien-1..3, fx-bung-no — xem FIXSMALL-REPORT.md mục 3)
      // Đợt KIẾP VÂN vòng 4: bộ mây bão sinh thật nhiều tầng có thể tích
      // (trần bão xa, bụng mây xoáy sấm, hai cụm mây gần cuộn trào gờ sáng)
      'assets/art/fx-kiep-van4-xa.png',
      'assets/art/fx-kiep-van4-bung.png',
      'assets/art/fx-kiep-van4-gan-1.png',
      'assets/art/fx-kiep-van4-gan-2.png',
      // Đợt DANMAP-WIDE: Đan Lô môn phái vòng 1 đã duyệt (532x706, 2 trạng thái nguội & cháy)
      'assets/art/danlo-cold.png',
      'assets/art/danlo-burning.png',
      // Đợt BICANH-V2: vật trang trí + rương Bí Cảnh Vô Hạn (standee vẽ
      // theo chiều sâu — phải có trong danh sách nạp trước vì standee của
      // map bí cảnh gắn động trong applyLayout, sau lúc preload).
      // CHƯA NGHIỆM THU (hình mới đợt V2, chờ Bui phán).
      'assets/art/dungeon/vh-decor-pillar.png',
      'assets/art/dungeon/vh-decor-crystal.png',
      'assets/art/dungeon/vh-decor-bones.png',
      'assets/art/dungeon/vh-decor-broken.png',
      'assets/art/dungeon/vh-chest.png',
      // Đợt LINHNHI-MOVE: 12 khung rig xương Godot hướng nam cho Linh Nhi
      // (walk 8 khung 10fps + idle 4 khung) — CHƯA NGHIỆM THU.
      'assets/art/linhnhi/linhnhi-walk-s-0.png',
      'assets/art/linhnhi/linhnhi-walk-s-1.png',
      'assets/art/linhnhi/linhnhi-walk-s-2.png',
      'assets/art/linhnhi/linhnhi-walk-s-3.png',
      'assets/art/linhnhi/linhnhi-walk-s-4.png',
      'assets/art/linhnhi/linhnhi-walk-s-5.png',
      'assets/art/linhnhi/linhnhi-walk-s-6.png',
      'assets/art/linhnhi/linhnhi-walk-s-7.png',
      'assets/art/linhnhi/linhnhi-idle-0.png',
      'assets/art/linhnhi/linhnhi-idle-1.png',
      'assets/art/linhnhi/linhnhi-idle-2.png',
      'assets/art/linhnhi/linhnhi-idle-3.png'
    ];

    var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (mapData && mapData.maps ? mapData : null);
    var allMaps = (holder && holder.maps) ? holder.maps : {};
    for (var mId in allMaps) {
      var m = allMaps[mId];
      if (m.bgImage && urls.indexOf(m.bgImage) === -1) urls.push(m.bgImage);
      if (m.standees) {
        for (var s = 0; s < m.standees.length; s++) {
          if (m.standees[s].asset && urls.indexOf(m.standees[s].asset) === -1) {
            urls.push(m.standees[s].asset);
          }
          if (m.standees[s].burningAsset && urls.indexOf(m.standees[s].burningAsset) === -1) {
            urls.push(m.standees[s].burningAsset);
          }
        }
      }
      if (m.npcs) {
        for (var n = 0; n < m.npcs.length; n++) {
          if (m.npcs[n].asset && urls.indexOf(m.npcs[n].asset) === -1) {
            urls.push(m.npcs[n].asset);
          }
        }
      }
    }

    // Đợt 4A: nạp sheet quái theo SPECIES — khóa assets là speciesId + '_sheet'
    // (và speciesId + '_skill_sheet' cho sheet chiêu của boss).
    var speciesSheetKeys = {};
    var monstersHolder = (typeof window !== 'undefined' && window.GameMonsters) ? window.GameMonsters : null;
    if (monstersHolder && monstersHolder.SPECIES) {
      for (var spId in monstersHolder.SPECIES) {
        var spDef = monstersHolder.SPECIES[spId];
        if (spDef.sheetAsset) {
          if (urls.indexOf(spDef.sheetAsset) === -1) urls.push(spDef.sheetAsset);
          (speciesSheetKeys[spDef.sheetAsset] = speciesSheetKeys[spDef.sheetAsset] || []).push(spId + '_sheet');
        }
        if (spDef.skillAsset) {
          if (urls.indexOf(spDef.skillAsset) === -1) urls.push(spDef.skillAsset);
          (speciesSheetKeys[spDef.skillAsset] = speciesSheetKeys[spDef.skillAsset] || []).push(spId + '_skill_sheet');
        }
      }
    }

    var remaining = urls.length;
    function checkDone() {
      remaining--;
      if (remaining <= 0) {
        assetsLoaded = true;
        if (callback) callback();
      }
    }

    for (var i = 0; i < urls.length; i++) {
      (function (url) {
        var img = new Image();
        img.onload = checkDone;
        img.onerror = function () {
          console.error('Không thể nạp tài nguyên:', url);
          checkDone();
        };
        img.src = url;
        assets[url] = img;
        if (speciesSheetKeys[url]) {
          for (var sk2 = 0; sk2 < speciesSheetKeys[url].length; sk2++) {
            assets[speciesSheetKeys[url][sk2]] = img;
          }
        }
        // Bí danh tương thích ngược
        if (url === 'assets/art/map-mieu-hoang-bg.png') assets['map_bg'] = img;
        if (url === 'assets/art/map-rung-doc-bg.png') assets['map_rung_doc_bg'] = img;
        if (url === 'assets/art/obj-temple.png') assets['temple'] = img;
        if (url === 'assets/art/obj-tree-pine.png') assets['pine'] = img;
        if (url === 'assets/art/obj-tree-broadleaf.png') assets['broadleaf_tree'] = img;
        if (url === 'assets/art/obj-fallen-log.png') assets['fallen_log'] = img;
        if (url === 'assets/art/npc-linhnhi.png') assets['linhnhi'] = img;
        // Đợt LINHNHI-MOVE: bí danh 12 khung rig hướng nam (CHƯA NGHIỆM THU).
        if (url === 'assets/art/linhnhi/linhnhi-walk-s-0.png') assets['linhnhi_walk_s_0'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-walk-s-1.png') assets['linhnhi_walk_s_1'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-walk-s-2.png') assets['linhnhi_walk_s_2'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-walk-s-3.png') assets['linhnhi_walk_s_3'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-walk-s-4.png') assets['linhnhi_walk_s_4'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-walk-s-5.png') assets['linhnhi_walk_s_5'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-walk-s-6.png') assets['linhnhi_walk_s_6'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-walk-s-7.png') assets['linhnhi_walk_s_7'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-idle-0.png') assets['linhnhi_idle_0'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-idle-1.png') assets['linhnhi_idle_1'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-idle-2.png') assets['linhnhi_idle_2'] = img;
        if (url === 'assets/art/linhnhi/linhnhi-idle-3.png') assets['linhnhi_idle_3'] = img;
        if (url === 'assets/chars/hanhan-idle.png') assets['hanhan_idle'] = img;
        if (url === 'assets/chars/hanhan-walk.png') assets['hanhan_walk'] = img;
        if (url === 'assets/chars/hanhan-face.png') assets['hanhan_face'] = img;
        if (url === 'assets/chars/hanhan-gen-idle-v2.png') assets['hanhan_gen_idle'] = img;
        if (url === 'assets/chars/hanhan-gen-walk-v2.png') assets['hanhan_gen_walk'] = img;
        if (url === 'assets/chars/hanhan-gen-hat-v2.png') assets['hanhan_gen_hat'] = img;
        if (url === 'assets/chars/sword_hand_v1.png') assets['sword_hand'] = img;
        if (url === 'assets/chars/thaotinh-sheet.png') assets['thaotinh_sheet'] = img;
        if (url === 'assets/chars/nhenxanh-sheet.png') assets['nhenxanh_sheet'] = img;
        if (url === 'assets/chars/cothuye-sheet.png') assets['cothuye_sheet'] = img;
        if (url === 'assets/art/icons-sheet.png') assets['icons_sheet'] = img;
        if (url === 'assets/chars/hanhan-thaicuc-atlas.png') assets['thaicuc_atlas'] = img;
        if (url === 'assets/chars/fx-thaicuc-yinyang.png') assets['thaicuc_yinyang'] = img;
        // FIXSMALL-3: bí danh vòng 3 đã gỡ cùng danh sách nạp (xem trên) —
        // tệp chưa có trong cây deploy; code vẽ đã kiểm naturalWidth > 0.
        if (url === 'assets/art/fx-kiep-van4-xa.png') assets['kiep_van4_xa'] = img;
        if (url === 'assets/art/fx-kiep-van4-bung.png') assets['kiep_van4_bung'] = img;
        if (url === 'assets/art/fx-kiep-van4-gan-1.png') assets['kiep_van4_gan_1'] = img;
        if (url === 'assets/art/fx-kiep-van4-gan-2.png') assets['kiep_van4_gan_2'] = img;
      })(urls[i]);
    }

    // HERB-CODE: nạp manifest linh dược (không chặn vòng nạp chính)
    if (typeof fetch !== 'undefined') {
      try {
        fetch('assets/art/herb/herb-manifest.json').then(function (r) { return r.json(); }).then(function (j) {
          herbManifestCache = j;
          if (typeof window !== 'undefined') window.__HERB_MANIFEST__ = j;
        }).catch(function () {});
      } catch (e) {}
    }

    // FIXSMALL-3: đã gỡ 2 lần nạp thăm dò hanhan-hat-idle/walk.png — tệp
    // chưa từng tồn tại ở bất kỳ cây nào nên mỗi lần mở game là 2 lỗi 404;
    // nón hiện vẽ qua atlas hanhan-gen-hat-v1 (drawGenHat), còn đường sheet
    // cũ đã kiểm hatWalk/hatIdle truthy nên thiếu tệp cũng bỏ qua như trước.
    // Khi nào có tệp nón rời thật thì thêm lại khối nạp này.

    // Đợt CHARINTEG: nạp JSON tọa độ khung của hai atlas sinh hình. Không
    // chặn vòng nạp chính — bộ máy vẽ tự lùi về sheet cũ cho tới khi dữ
    // liệu về, và lùi hẳn nếu nạp hỏng.
    if (typeof fetch === 'function') {
      try {
        fetch('assets/chars/hanhan-gen-idle-v1.json').then(function (r) {
          return r && r.ok ? r.json() : null;
        }).then(function (j) {
          var idx = buildGenIndex(j);
          if (idx) hanhanGenData.idle = idx;
        }).catch(function () {});
        fetch('assets/chars/hanhan-gen-walk-v1.json').then(function (r) {
          return r && r.ok ? r.json() : null;
        }).then(function (j) {
          var idx = buildGenIndex(j);
          if (idx) hanhanGenData.walk = idx;
        }).catch(function () {});
        fetch('assets/chars/hanhan-gen-hat-v1.json').then(function (r) {
          return r && r.ok ? r.json() : null;
        }).then(function (j) {
          var idx = buildGenHatIndex(j);
          if (idx) hanhanGenHat = idx;
        }).catch(function () {});
        fetch('assets/chars/hanhan-gen-grip-v1.json').then(function (r) {
          return r && r.ok ? r.json() : null;
        }).then(function (j) {
          if (j && j.gen && j.gen.idle && j.gen.walk) hanhanGrip = j;
        }).catch(function () {});
        // Đợt COMBAT-RIG: nạp lười 5 atlas + JSON dải combat (không chặn
        // màn hình nạp; lỗi thì dải combat vắng, game giữ hành vi live).
        HH_COMBAT_MOVES.forEach(function (mv) {
          try {
            var cImg = new Image();
            cImg.onload = function () { assets['hanhan_combat_' + mv] = cImg; };
            cImg.onerror = function () {};
            cImg.src = 'assets/chars/hanhan-combat-' + mv + '-v1.png';
            fetch('assets/chars/hanhan-combat-' + mv + '-v1.json').then(function (r) {
              return r && r.ok ? r.json() : null;
            }).then(function (j) {
              var idx = buildCombatIndex(j, mv);
              if (idx) hanhanCombatData[mv] = idx;
            }).catch(function () {});
          } catch (e) {}
        });
        // Đợt AXE: nạp lười atlas rìu chặt củi riêng (không chặn màn hình
        // nạp; lỗi thì chặt củi lùi về hái tức thời cũ, combat giữ nguyên).
        try {
          var axImg = new Image();
          axImg.onload = function () { assets['hanhan_chop_axe'] = axImg; };
          axImg.onerror = function () {};
          axImg.src = 'assets/chars/hanhan-chop-axe-v1.png';
          fetch('assets/chars/hanhan-chop-axe-v1.json').then(function (r) {
            return r && r.ok ? r.json() : null;
          }).then(function (j) {
            var idx = buildCombatIndex(j, 'axe');
            if (idx) hanhanAxeChopData = idx;
          }).catch(function () {});
        } catch (e) {}
      } catch (e) {}
    }
  }

  function initEngine(canvasEl, playerObj, mapObj, onReady) {
    canvas = canvasEl;
    ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
    player = playerObj;
    if (player) {
      try {
        Object.defineProperty(player, 'path', {
          get: function () { return currentPath; },
          set: function (val) { currentPath = Array.isArray(val) ? val : []; },
          configurable: true,
          enumerable: true
        });
      } catch (e) {
        player.path = currentPath;
      }
    }
    if (typeof mapObj === 'string') {
      currentMapId = mapObj;
      var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (typeof require !== 'undefined' ? require('./mapdata.js') : null);
      if (holder && holder.maps && holder.maps[mapObj]) {
        mapData = holder.maps[mapObj];
      } else if (holder && holder.getMap) {
        mapData = holder.getMap(mapObj);
      } else {
        mapData = holder;
      }
    } else if (mapObj) {
      mapData = mapObj;
      if (mapObj.id) currentMapId = mapObj.id;
    } else {
      mapData = typeof window !== 'undefined' ? window.MapData : (typeof require !== 'undefined' ? require('./mapdata.js') : null);
      currentMapId = 'mieu_hoang';
    }
    zoneClock = 0; // Đợt V1 chặng 0: vào map mới -> đồng hồ nhịp vùng chạy lại từ đầu
    stateAPI = typeof window !== 'undefined' ? window.GameState : (typeof require !== 'undefined' ? require('./state.js') : null);
    audioAPI = typeof window !== 'undefined' ? window.GameAudio : null;
    pathfinder = typeof window !== 'undefined' ? window.Pathfinder : (typeof require !== 'undefined' ? require('./pathfind.js') : null);
    combatAPI = typeof window !== 'undefined' ? window.GameCombat : null;
    monstersAPI = typeof window !== 'undefined' ? window.GameMonsters : (typeof require !== 'undefined' ? require('./monsters.js') : null);
    skillsAPI = typeof window !== 'undefined' ? window.GameSkills : (typeof require !== 'undefined' ? require('./skills.js') : null);
    // Tương thích save cũ: đã nhận nhiệm vụ tông môn đầu tiên (sectStage >= 2) mà chưa
    // có kiếm nào trong túi/trang bị thì được cấp Kiếm Đệ Tử một lần ngay khi nạp.
    // Đợt JOYFIX: điều kiện cấp bù xét theo cờ ĐÃ NHẬN THẬT (starterSwordReceived)
    // để cả save từng bị bản cũ đóng cờ oan (Granted=true mà chưa hề nhận kiếm)
    // cũng được cấp bù khi nạp lại.
    if (player && player.quests && (player.quests.sectStage || 0) >= 2 && !player.quests.starterSwordReceived) {
      grantStarterSword(false);
    }
    // Đợt SPELLS: tương thích save cũ, tự động đồng bộ mở khóa pháp quyết
    try {
      var ldAPI_boot = (typeof window !== 'undefined' && window.GameLinhDien) ? window.GameLinhDien : (typeof global !== 'undefined' && global.GameLinhDien ? global.GameLinhDien : (typeof require !== 'undefined' ? require('./linhdien.js') : null));
      if (ldAPI_boot && ldAPI_boot.syncQuestSpells) ldAPI_boot.syncQuestSpells(player, true);
    } catch (e) {}

    // Đợt LINHME: Bắt kịp thời gian thực cho hiệu ứng thức ăn (Food Buff Real-Time Catch-Up)
    var foodBuffInit = (typeof window !== 'undefined') ? window.GameFoodBuff : null;
    if (!foodBuffInit && typeof require === 'function') {
      try { foodBuffInit = require('./food-buff.js'); } catch (e) { foodBuffInit = null; }
    }
    if (foodBuffInit && player && player.foodBuff) {
      foodBuffInit.applyOfflineCatchUp(player, Date.now());
    }

    // Đợt LINHME: Khởi tạo state Vườn Linh Mễ Tông Môn 32 ô
    var farmInit = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
    if (!farmInit && typeof require === 'function') {
      try { farmInit = require('./tong-mon-farm.js'); } catch (e) { farmInit = null; }
    }
    if (farmInit && player) {
      farmInit.ensureState(player);
    }


    // Đợt M2: đảm bảo trạng thái mở đầu + đặt lại trận/đêm còn dở nếu lần
    // chơi trước thoát giữa chừng (đánh lại từ đầu, không kẹt cổng).
    try {
      var mdInit = getMoDauAPI();
      if (mdInit && player) {
        var stInit = mdInit.ensureState(player);
        if (stInit.battle.id) mdInit.resetBattle(player);
        if (stInit.siege.active) mdInit.resetSiege(player);
        stInit.meditation.active = false;
        modauFollower.init = false;
        modauSiegeRestTimer = 0;
        modauCycle = null;
        modauControlLock = 0;
        modauMeditating = false;
      }
    } catch (e) {}
    onReadyCallback = onReady;

    if (canvas) resizeCanvas();
    if (player && mapData) updateCamera();
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', resizeCanvas);
      setupInputs();
    }

    preloadAssets(function () {
      initFieldMonsters();
      if (onReadyCallback) onReadyCallback();
    });
  }

  var userZoom = 1.0;

  // ZOOM-PHONE (Bui lệnh 19:33 ngày 2026-11-24): pinch-to-zoom bằng 2 ngón
  // tay trên canvas thế giới. Đặt ở phạm vi module (không đặt trong
  // setupInputs) để export isPinching nhìn thấy được. Chỉ ngón chạm TRÊN
  // canvas mới tính (nút HUD và cần gậy là phần tử riêng nên pointerdown
  // của chúng không tới đây). Ngón thứ 2 chạm vào thì bắt đầu pinch và hủy
  // ngay bước đi / đường tự chạy mà ngón đầu đã kích hoạt; 1 ngón thì vẫn
  // bấm-để-đi như cũ.
  var pinch = { active: false, pointers: {}, startDist: 0, startZoom: 1, moved: false };
  function pinchDist() {
    var ids = Object.keys(pinch.pointers);
    if (ids.length < 2) return 0;
    var a = pinch.pointers[ids[0]], b = pinch.pointers[ids[1]];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function pinchCancelWorldAction() {
    currentPath = [];
    if (player) player.path = currentPath;
    pendingInteraction = null;
    if (autoPath.active) cancelAutoPath(true);
    if (travelState.active) cancelTravel();
    if (typeof window !== 'undefined' && window.GameUI &&
        typeof window.GameUI.cancelJoystick === 'function') window.GameUI.cancelJoystick();
  }
  function pinchUpdateZoomLabel() {
    try {
      var valEl = document.getElementById('setting-zoom-val');
      if (valEl) valEl.textContent = Math.round(userZoom * 100) + '%';
    } catch (e) {}
  }
  function pinchSaveZoom() {
    try {
      if (stateAPI && stateAPI.saveSettings) {
        stateAPI.saveSettings({ zoom: userZoom, display: { zoom: userZoom } });
      }
    } catch (e) {}
  }
  function isPinching() { return pinch.active; }

  // Đợt RETINA: tỉ lệ backing store so với điểm ảnh CSS (DPR, trần 2) và
  // kích thước viewport theo điểm ảnh CSS. Mọi tọa độ vẽ/chạm của game vẫn
  // theo điểm ảnh CSS; chỉ mật độ điểm ảnh thật của canvas tăng lên.
  var renderScale = 1;
  var canvasCssW = 0;
  var canvasCssH = 0;

  function getUserZoom() {
    return userZoom;
  }

  function setUserZoom(f) {
    var val = Number(f);
    if (!isFinite(val)) val = 1.0;
    userZoom = Math.max(0.5, Math.min(1.5, Math.round(val * 100) / 100)); // ZOOMWIDE: mức thu nhỏ tối thiểu 0.75 -> 0.5 để nhìn map rộng hơn
    resizeCanvas();
    return userZoom;
  }

  function getCameraScale() {
    return camera.scale;
  }

  // Đợt RETINA: DPR của thiết bị, trần 2 để cân bằng độ nét và hiệu năng
  // (màn DPR 3 vẫn vẽ ở 2 — đủ nét, không tốn gấp 9 lần điểm ảnh).
  function getCappedDpr() {
    if (typeof window === 'undefined' || typeof window.devicePixelRatio !== 'number' ||
        !isFinite(window.devicePixelRatio) || window.devicePixelRatio <= 0) return 1;
    return Math.min(2, window.devicePixelRatio);
  }

  function resizeCanvas() {
    if (!canvas || typeof window === 'undefined') return;
    var w = window.innerWidth;
    var h = window.innerHeight;
    // Đợt RETINA: backing store = CSS × DPR (trần 2) để hình nét trên điện
    // thoại; CSS của canvas vẫn 100%/100% nên bố cục không đổi.
    renderScale = getCappedDpr();
    canvasCssW = w;
    canvasCssH = h;
    canvas.width = Math.round(w * renderScale);
    canvas.height = Math.round(h * renderScale);

    var baseScale = h / 720;
    var targetScale = baseScale * userZoom;
    camera.scale = Math.max(0.4, Math.min(2.5, targetScale));
    camera.viewportW = w / camera.scale;
    camera.viewportH = h / camera.scale;
  }

  function initFieldMonsters() {
    spawnFieldMonstersForMap(mapData);
  }

  function spawnFieldMonstersForMap(map) {
    fieldMonsters = [];
    if (!monstersAPI || !map) return;
    var packs = map.monsterPacks;
    if (!packs && map.id === 'rung-doc') {
      packs = monstersAPI.RUNG_DOC_PACKS;
    }
    if (!packs || packs.length === 0) return;

    for (var p = 0; p < packs.length; p++) {
      var pack = packs[p];
      for (var c = 0; c < pack.count; c++) {
        var angle = Math.random() * Math.PI * 2;
        var dist = (c === 0) ? 0 : (15 + Math.random() * (pack.spread || 40));
        var mx = pack.anchor.x + Math.cos(angle) * dist;
        var my = pack.anchor.y + Math.sin(angle) * dist;
        var m = monstersAPI.createMonster(pack.speciesId, mx, my, pack.anchor.x, pack.anchor.y, {
          spawnGraceTimer: 0
        });
        m.packId = pack.id;
        m.mapId = map.id;
        fieldMonsters.push(m);
      }
    }
  }

  // ============================================================
  // Đợt P2C: THÁP THÍ LUYỆN — sinh/thu quái theo đợt tầng
  // ============================================================
  // Ba hàm dưới đây chỉ là móc hẹp cho js/thap-tu-luyen.js: tạo quái bằng
  // đúng monstersAPI.createMonster + steering hiện có, gắn nhãn `towerTag` để
  // module biết con nào thuộc đợt tháp. Không sửa cách quái thường được sinh,
  // cập nhật, rơi đồ (rollDrops giữ nguyên) hay hồi sinh.
  function spawnTowerMonster(speciesId, x, y) {
    if (!monstersAPI || !monstersAPI.createMonster) return null;
    var m = monstersAPI.createMonster(speciesId, x, y, x, y, {
      state: 'aggro',
      spawnGraceTimer: 1.0
    });
    m.mapId = currentMapId;
    m.towerTag = 'thap_tu_luyen';
    fieldMonsters.push(m);
    return m;
  }

  function removeTowerMonster(m) {
    if (!m) return;
    var idx = fieldMonsters.indexOf(m);
    if (idx >= 0) fieldMonsters.splice(idx, 1);
    if (targetMonster === m) targetMonster = null;
  }

  function clearTowerMonsters() {
    for (var i = fieldMonsters.length - 1; i >= 0; i--) {
      var m = fieldMonsters[i];
      if (!m || !m.towerTag) continue;
      if (targetMonster === m) targetMonster = null;
      fieldMonsters.splice(i, 1);
    }
  }

  // Đợt BI-CANH-VO-HAN: quái bí cảnh vô hạn — cùng mẫu móc tháp, nhãn riêng
  // 'bi_canh_vo_han' (quái bí cảnh không lẫn quái tháp / quái map thường).
  function spawnDungeonMonster(speciesId, x, y) {
    if (!monstersAPI || !monstersAPI.createMonster) return null;
    var m = monstersAPI.createMonster(speciesId, x, y, x, y, {
      state: 'aggro',
      spawnGraceTimer: 1.0
    });
    m.mapId = currentMapId;
    m.dungeonTag = 'bi_canh_vo_han';
    fieldMonsters.push(m);
    return m;
  }

  function removeDungeonMonster(m) {
    if (!m) return;
    var idx = fieldMonsters.indexOf(m);
    if (idx >= 0) fieldMonsters.splice(idx, 1);
    if (targetMonster === m) targetMonster = null;
  }

  function clearDungeonMonsters() {
    for (var i = fieldMonsters.length - 1; i >= 0; i--) {
      var m = fieldMonsters[i];
      if (!m || !m.dungeonTag) continue;
      if (targetMonster === m) targetMonster = null;
      fieldMonsters.splice(i, 1);
    }
  }

  function setupInputs() {
    if (typeof window === 'undefined') return;

    window.addEventListener('keydown', function (e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      var handled = true;
      switch (e.key.toLowerCase()) {
        case 'w':
        case 'arrowup':
          keysDown.up = true;
          break;
        case 's':
        case 'arrowdown':
          keysDown.down = true;
          break;
        case 'a':
        case 'arrowleft':
          keysDown.left = true;
          break;
        case 'd':
        case 'arrowright':
          keysDown.right = true;
          break;
        case 'r':
          // Đợt N2: phím nhanh cưỡi/xuống thú — không hủy đường đi.
          e.preventDefault();
          toggleRideQuick();
          handled = false;
          break;
        case ' ':
        case 'e':
          // Phím Space/E = nút hành động theo ngữ cảnh (cùng hành vi với nút trên HUD)
          e.preventDefault();
          performContextAction();
          break;
        default:
          handled = false;
      }
      if (handled) {
        cancelAutoPath(true);
        cancelTravel();
        currentPath = [];
        pendingInteraction = null;
        if (audioAPI) audioAPI.init();
      }
    });

    window.addEventListener('keyup', function (e) {
      switch (e.key.toLowerCase()) {
        case 'w':
        case 'arrowup':
          keysDown.up = false;
          break;
        case 's':
        case 'arrowdown':
          keysDown.down = false;
          break;
        case 'a':
        case 'arrowleft':
          keysDown.left = false;
          break;
        case 'd':
        case 'arrowright':
          keysDown.right = false;
          break;
      }
    });

    canvas.addEventListener('pointerdown', function (e) {
      if (audioAPI) audioAPI.init();
      if (pinch.active) return;
      pinch.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (Object.keys(pinch.pointers).length === 2) {
        pinch.active = true;
        pinch.startDist = pinchDist();
        pinch.startZoom = userZoom;
        pinch.moved = false;
        pinchCancelWorldAction();
        return;
      }
      var rect = canvas.getBoundingClientRect();
      var screenX = e.clientX - rect.left;
      var screenY = e.clientY - rect.top;

      var worldX = camera.x + screenX / camera.scale;
      var worldY = camera.y + screenY / camera.scale;

      handleWorldClick(worldX, worldY);
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!pinch.pointers[e.pointerId]) return;
      pinch.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (!pinch.active) return;
      var d = pinchDist();
      if (pinch.startDist > 0 && d > 0) {
        setUserZoom(pinch.startZoom * (d / pinch.startDist));
        pinch.moved = true;
        pinchUpdateZoomLabel();
      }
    });
    var pinchEndPointer = function (e) {
      if (!pinch.pointers[e.pointerId]) return;
      delete pinch.pointers[e.pointerId];
      if (pinch.active && Object.keys(pinch.pointers).length < 2) {
        pinch.active = false;
        if (pinch.moved) pinchSaveZoom();
      }
    };
    canvas.addEventListener('pointerup', pinchEndPointer);
    canvas.addEventListener('pointercancel', pinchEndPointer);
  }

  function isNpcActive(npc) {
    if (!npc) return false;
    // MATAM-FIX 2026-12-27: NPC theo bước mở đầu (Mã Tam trước nhà Tây
    // Lương) chỉ hiện đúng bước, cùng luật điểm tương tác modau.
    if (npc.modauStep || npc.modauSteps || npc.modauGate) {
      return modauInteractableVisible(npc);
    }
    // Đợt P2I: NPC có cổng hiển thị riêng (thương nhân lưu động / sạp chợ đêm).
    if (npc.p2iGate) {
      var p2iApi = (typeof window !== 'undefined') ? window.GameP2I : null;
      if (!p2iApi || typeof p2iApi.isNpcVisible !== 'function' || !p2iApi.isNpcVisible(npc.id)) return false;
    }
    if (!npc.questGate) return true;
    var s = (player && player.quests && player.quests.sectStage !== undefined) ? player.quests.sectStage : 0;
    if (npc.questGate === 'before_departure') return s < 1;
    if (npc.questGate === 'after_departure') return s >= 1;
    return true;
  }

  /**
   * Kiểm tra người chơi có đang đứng trong tầm tương tác của NPC:
   * 1. Khoảng cách chân-chân <= INTERACTION_RANGE (48px) — tầm tương tác chuẩn của game
   * 2. Hoặc khoảng cách tới standTile <= 60px
   * 3. Hoặc khoảng cách tâm-tâm <= 110px
   */
  function isPlayerInNpcRange(npc) {
    if (!player || !npc) return false;
    var distFeet = Math.hypot(player.x - npc.feetX, player.y - npc.feetY);
    if (distFeet <= INTERACTION_RANGE) return true;
    if (npc.standTile) {
      var distStand = Math.hypot(player.x - npc.standTile.x, player.y - npc.standTile.y);
      if (distStand <= 60) return true;
    }
    var cx = (npc.x || 0) + (npc.w || 72) / 2;
    var cy = (npc.y || 0) + (npc.h || 120) / 2;
    if (Math.hypot(player.x - cx, player.y - cy) <= 110) return true;
    return false;
  }

  function handleWorldClick(worldX, worldY) {
    if (!player || !mapData) return;
    if (autoPath.active) cancelAutoPath(true);
    if (travelState.active) cancelTravel();
    currentPath = [];
    pendingInteraction = null;
    if (player) player.path = currentPath;

    // 1. Kiểm tra click vào quái vật
    if (fieldMonsters.length > 0) {
      var clickedMonster = findMonsterAt(worldX, worldY);
      if (clickedMonster) {
        targetMonster = clickedMonster;
        var distM = Math.hypot(player.x - targetMonster.x, player.y - targetMonster.y);
        if (distM > 50) {
          triggerPathTo(targetMonster.x, targetMonster.y, null);
        }
        return;
      }
    }

    targetMonster = null;

    // 2. Click vào NPC
    var npcsToCheck = (mapData.npcs && mapData.npcs.length > 0) ? mapData.npcs : [];
    if (mapData.linhnhi && npcsToCheck.indexOf(mapData.linhnhi) === -1) {
      npcsToCheck = npcsToCheck.concat([mapData.linhnhi]);
    }
    if (npcsToCheck.length > 0) {
      // Đợt BANHBAO (2026-11-20): dấu "!" nhiệm vụ vẽ nổi trên đầu NPC
      // (tâm ở npc.y - 18, bán kính 11) nhưng hộp bấm cũ bắt đầu ở npc.y - 10
      // nên chạm đúng tâm "!" trượt ra ngoài — mở rộng hộp lên trên khi NPC
      // này đang là mục tiêu nhiệm vụ (lúc có vẽ "!").
      var qTargetClick = (typeof getQuestTargetInfo === 'function') ? getQuestTargetInfo() : null;
      for (var n = 0; n < npcsToCheck.length; n++) {
        var npc = npcsToCheck[n];
        if (!isNpcActive(npc)) continue;
        var isQTarget = !!(qTargetClick && qTargetClick.kind === 'npc' && qTargetClick.npcId === npc.id);
        var bounds = {
          x: npc.x - 10,
          y: isQTarget ? npc.y - 36 : npc.y - 10,
          w: npc.w + 20,
          h: isQTarget ? npc.h + 46 : npc.h + 20
        };
        if (worldX >= bounds.x && worldX <= bounds.x + bounds.w &&
            worldY >= bounds.y && worldY <= bounds.y + bounds.h) {
          if (isPlayerInNpcRange(npc)) {
            // Đứng gần: Mở thoại ngay trong cùng sự kiện chạm, không tạo đường đi, không di chuyển 1 pixel
            currentPath = [];
            pendingInteraction = null;
            if (player) player.path = currentPath;
            triggerDialogue(npc);
          } else {
            // Ở xa: Tự tìm đường tới cạnh NPC, mở thoại đúng một lần khi tới nơi
            (function (targetNpc) {
              var destX = (targetNpc.standTile && targetNpc.standTile.x !== undefined) ? targetNpc.standTile.x : targetNpc.feetX;
              var destY = (targetNpc.standTile && targetNpc.standTile.y !== undefined) ? targetNpc.standTile.y : targetNpc.feetY;
              triggerPathTo(destX, destY, {
                type: 'npc',
                onArrive: function () { triggerDialogue(targetNpc); }
              });
            })(npc);
          }
          return;
        }
      }
    }

    // 2b. Đợt BANHBAO (2026-11-20): Linh Nhi đang đi theo (follower) vẽ ở vị
    // trí sống, không còn ở điểm tĩnh trong mapData — hộp bấm tĩnh không bao
    // giờ trúng nên chạm vào cô bé (hay dấu "!" trên đầu, tâm ở f.y - 136)
    // đều không có tác dụng. Kiểm tra thêm hộp quanh follower: gần thì mở
    // thoại ngay, xa thì đi tới rồi mở thoại đúng một lần khi tới nơi.
    if (typeof modauFollower !== 'undefined' && modauFollower.init &&
        mapData && mapData.linhnhi && isNpcActive(mapData.linhnhi)) {
      var fBounds = {
        x: modauFollower.x - 35,
        y: modauFollower.y - 150,
        w: 70,
        h: 170
      };
      if (worldX >= fBounds.x && worldX <= fBounds.x + fBounds.w &&
          worldY >= fBounds.y && worldY <= fBounds.y + fBounds.h) {
        var distF = Math.hypot(player.x - modauFollower.x, player.y - modauFollower.y);
        if (distF <= INTERACTION_RANGE) {
          currentPath = [];
          pendingInteraction = null;
          if (player) player.path = currentPath;
          triggerDialogue(mapData.linhnhi);
        } else {
          (function (fX, fY, fNpc) {
            triggerPathTo(fX, fY, {
              type: 'npc',
              onArrive: function () { triggerDialogue(fNpc); }
            });
          })(modauFollower.x, modauFollower.y, mapData.linhnhi);
        }
        return;
      }
    }

    // 3. Click vào Harvest Node
    if (mapData.harvestNodes && mapData.harvestNodes.length > 0) {
      for (var h = 0; h < mapData.harvestNodes.length; h++) {
        var hn = mapData.harvestNodes[h];
        var hr = hn.radius || 48;
        if (Math.hypot(worldX - hn.x, worldY - hn.y) <= hr) {
          var distToHn = Math.hypot(player.x - hn.x, player.y - hn.y);
          if (distToHn <= hr) {
            currentPath = [];
            pendingInteraction = null;
            if (player) player.path = currentPath;
            executeHarvestNode(hn);
          } else {
            (function (targetHn) {
              triggerPathTo(targetHn.x, targetHn.y, {
                type: 'harvest',
                onArrive: function () { executeHarvestNode(targetHn); }
              });
            })(hn);
          }
          return;
        }
      }
    }

    // 3b. Đợt LINHME-MAP: Click vào ô trồng trên Ruộng Linh Mễ (GameTongMonFarm)
    if (currentMapId === 'ruong-linh-me') {
      var farmApiClick = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
      if (farmApiClick && farmApiClick.getPlotsConfig) {
        var pConfigs = farmApiClick.getPlotsConfig();
        for (var pi = 0; pi < pConfigs.length; pi++) {
          var pcfg = pConfigs[pi];
          var pr = pcfg.radius || 24;
          if (Math.hypot(worldX - pcfg.x, worldY - pcfg.y) <= pr) {
            var distToPlot = Math.hypot(player.x - pcfg.x, player.y - pcfg.y);
            if (distToPlot <= 60) {
              currentPath = [];
              pendingInteraction = null;
              if (player) player.path = currentPath;
              executePlotClick(pi, pcfg);
            } else {
              (function (targetPi, targetCfg) {
                triggerPathTo(targetCfg.x, targetCfg.y, {
                  type: 'farm_plot',
                  onArrive: function () { executePlotClick(targetPi, targetCfg); }
                });
              })(pi, pcfg);
            }
            return;
          }
        }
      }
    }

    // 3c. Đợt PLOTFIELD: Click vào ô Linh Điền trên map Miếu Hoang
    // (GameLinhDien). Cùng chuẩn neo như §3b: ≤60px thì hành động ngay,
    // xa hơn thì đi tới tâm ô rồi hành động khi tới nơi.
    if (currentMapId === 'mieu_hoang') {
      var ldApiClick = (typeof window !== 'undefined') ? window.GameLinhDien : null;
      if (ldApiClick && ldApiClick.getFieldPlotsConfig) {
        var ldConfigs = ldApiClick.getFieldPlotsConfig();
        for (var lpi = 0; lpi < ldConfigs.length; lpi++) {
          var lcfg = ldConfigs[lpi];
          var lr = lcfg.radius || 32;
          if (Math.hypot(worldX - lcfg.x, worldY - lcfg.y) <= lr) {
            lastLinhDienPlotTouched = lpi; // đích mặc định cho Thôi Sinh
            var distToLdPlot = Math.hypot(player.x - lcfg.x, player.y - lcfg.y);
            if (distToLdPlot <= 60) {
              currentPath = [];
              pendingInteraction = null;
              if (player) player.path = currentPath;
              executeLinhDienPlotClick(lpi, lcfg);
            } else {
              (function (targetLpi, targetLcfg) {
                triggerPathTo(targetLcfg.x, targetLcfg.y, {
                  type: 'linhdien_plot',
                  onArrive: function () { executeLinhDienPlotClick(targetLpi, targetLcfg); }
                });
              })(lpi, lcfg);
            }
            return;
          }
        }
      }
    }

    // 4. Click vào Interactable
    if (mapData.interactables && mapData.interactables.length > 0) {
      for (var i = 0; i < mapData.interactables.length; i++) {
        var it = mapData.interactables[i];
        // Đợt M2: điểm tương tác theo bước chỉ hiện đúng bước/trạng thái.
        if (!modauInteractableVisible(it)) continue;
        var ir = it.radius || 48;
        if (Math.hypot(worldX - it.x, worldY - it.y) <= ir) {
          var distToIt = Math.hypot(player.x - it.x, player.y - it.y);
          if (distToIt <= ir) {
            currentPath = [];
            pendingInteraction = null;
            if (player) player.path = currentPath;
            executeInteractableAction(it);
          } else {
            (function (targetIt) {
              // Đợt COLLISION-FIX: điểm tương tác có standPoint (Đan Lô) thì
              // dẫn tới điểm đứng, không dẫn tới điểm neo trong bệ lò —
              // gương đúng logic standTile của NPC ở §2 bên trên.
              var destX = (targetIt.standPoint && targetIt.standPoint.x !== undefined) ? targetIt.standPoint.x : targetIt.x;
              var destY = (targetIt.standPoint && targetIt.standPoint.y !== undefined) ? targetIt.standPoint.y : targetIt.y;
              triggerPathTo(destX, destY, {
                type: 'interactable',
                onArrive: function () { executeInteractableAction(targetIt); }
              });
            })(it);
          }
          return;
        }
      }
    }

    // 5. Click di chuyển thông thường
    triggerPathTo(worldX, worldY, null);
  }

  var lastOpenedDialogue = null;
  function triggerDialogue(npc) {
    if (!npc) return;
    // MATAM-FIX 2026-12-27: nói chuyện với Mã Tam trước nhà = đối đầu
    // luôn (hội thoại ép giá + trận tay chân), như bấm điểm "Đối đầu".
    if (npc.id === 'npc_matam_tayluong') { modauTriggerBattle('matam1'); return; }
    var stepInfo = getQuestTargetInfo();
    var isTarget = stepInfo && stepInfo.kind === 'npc' && stepInfo.npcId === npc.id;
    var lines = (isTarget && npc.dialogueQuest && npc.dialogueQuest.length > 0) ? npc.dialogueQuest : (npc.dialogueDefault || npc.dialogue || []);
    // Đợt M2: hội thoại theo trạng thái mở đầu (Linh Nhi cột mốc Hộ Muội,
    // kiểm trắc Chưởng Môn, lão già + Chấp Sự tuyến giả mạo tông chủ).
    var mdDlg = getMoDauAPI();
    if (mdDlg && player) {
      if (npc.id === 'npc_linhnhi' && player.quests && player.quests.talked_linhnhi) {
        var ln = mdDlg.getLinhNhiLines(player);
        if (ln && ln.lines) lines = ln.lines;
      } else if (npc.id === 'npc_chuongmon' && mdDlg.canKiemTrac(player)) {
        lines = mdDlg.KIEM_TRAC_LINES.slice();
      } else if (npc.id === 'npc_lao_gia') {
        lines = mdDlg.getFakeSectLines(player, 'laoGia');
      } else if (npc.id === 'npc_chapsu' && mdDlg.fakeSectEligible(player) &&
          mdDlg.ensureState(player).fakeSect.hasLetter) {
        lines = mdDlg.FAKE_CHAPSU_LINES.slice();
      }
    }
    var resolvedNpc = Object.assign({}, npc, { dialogue: lines });
    lastOpenedDialogue = resolvedNpc;

    var ui = (typeof window !== 'undefined' && window.GameUI)
      ? window.GameUI
      : (typeof globalThis !== 'undefined' && globalThis.GameUI)
        ? globalThis.GameUI
        : (global && global.GameUI ? global.GameUI : null);
    if (ui && ui.openDialogue) {
      ui.openDialogue(resolvedNpc);
    }
  }

  function triggerDialogueLinhNhi() {
    triggerDialogue(mapData.linhnhi);
  }

  function triggerLockedDoorToast() {
    if (audioAPI) audioAPI.playDoorKnock();
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast((mapData.temple && mapData.temple.lockedToast) ? mapData.temple.lockedToast : 'Miếu đang khóa — đợt sau mở');
    }
  }

  // ---- Đợt questsword: TẶNG KIẾM ĐỆ TỬ khi nhận nhiệm vụ tông môn đầu tiên ----
  var STARTER_SWORD_ID = 'kiem-de-tu';
  var SWORD_ITEM_IDS = ['kiem-de-tu', 'kiem-go', 'kiem-sat'];
  var pendingSwordToast = false;

  // Đợt JOYFIX 2026-11-09: "đã có kiếm" phải là có đúng KIẾM ĐỆ TỬ. Bản cũ
  // tính cả Kiếm Gỗ/Kiếm Sắt là "đã có kiếm" rồi ĐÓNG cờ cấp trong im lặng —
  // đệ tử nào có kiếm khác trong người trước mốc nhập môn sẽ mất hẳn lần cấp
  // tông môn (không kiếm, không thông báo), đúng triệu chứng người chơi báo
  // "nhập Thanh Vân Tông mà chưa thấy nhiệm vụ cấp kiếm ở đầu".
  function playerOwnsSword() {
    if (!player) return false;
    if (player.equipment && equipmentIdOf(player.equipment.weapon) === STARTER_SWORD_ID) return true;
    if (player.bag && player.bag.slots) {
      for (var i = 0; i < player.bag.slots.length; i++) {
        var s = player.bag.slots[i];
        if (s && s.itemId === STARTER_SWORD_ID) return true;
      }
    }
    return false;
  }

  // Tặng Kiếm Đệ Tử đúng một lần: hai cờ tách bạch (đợt JOYFIX) —
  // quests.starterSwordGranted = đã xử lý mốc cấp; quests.starterSwordReceived
  // = đã THẬT SỰ nhận kiếm vào túi/trang bị. Save cũ bị bản trước nuốt cấp có
  // Granted=true nhưng Received trống và trong người không có Kiếm Đệ Tử:
  // được cấp bù đúng một lần ở lần nạp/mốc này, rồi Received khóa lại (đã nhận
  // thật mà bán/thả mất thì không cấp lại).
  // Trả true nếu vừa tặng xong. feedback=false khi chạy lúc nạp save (toast hoãn tới start()).
  function grantStarterSword(feedback) {
    if (!player || !player.quests || !stateAPI) return false;
    var q = player.quests;
    if (playerOwnsSword()) {
      if (!q.starterSwordGranted || !q.starterSwordReceived) {
        q.starterSwordGranted = true;
        q.starterSwordReceived = true;
        stateAPI.savePlayer(player);
      }
      return false;
    }
    if (q.starterSwordReceived) return false;
    var res = stateAPI.addItemToBag(player, STARTER_SWORD_ID, 1);
    if (!res || !res.success) return false; // Túi đầy: giữ cờ tắt, lần nạp sau thử lại
    q.starterSwordGranted = true;
    q.starterSwordReceived = true;
    stateAPI.savePlayer(player);
    if (feedback) {
      spawnFloatingText('Nhận được: Kiếm Đệ Tử', player.x, player.y - 35, '#ffe9a8');
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.refreshHUD();
        window.GameUI.showToast('Nhận được: Kiếm Đệ Tử');
      }
    } else {
      pendingSwordToast = true;
    }
    return true;
  }

  function handleNpcTalked(npcId) {
    // Đợt P2I: đóng thoại khách lạ / sạp đêm -> mở bảng mua bán của đợt.
    if (npcId && npcId.indexOf('p2i_') === 0 && typeof window !== 'undefined' && window.GameP2I) {
      if (window.GameP2I.onNpcTalked(npcId)) return;
    }
    if (!player || !player.quests) return;
    // Đợt chopwood: chụp cờ talked_linhnhi TRƯỚC hook onNpcTalked — hook
    // (syncLegacy trong quests.js:1030) đặt cờ này ngay khi quest nói chuyện
    // hoàn thành, nên kiểm sau hook thì nhánh Linh Nhi dưới kia không bao
    // giờ vào, toast "Chặt 3 Bó Củi" không hiện.
    var talkedLinhnhiBefore = !!player.quests.talked_linhnhi;
    // Đợt E4: Kích hoạt hook nhiệm vụ dạng dữ liệu (quests.js)
    var qAPI = (typeof window !== 'undefined' && window.GameQuests)
      ? window.GameQuests
      : (typeof global !== 'undefined' && global.GameQuests ? global.GameQuests : (typeof require !== 'undefined' ? (function () { try { return require('./quests.js'); } catch (e) { return null; } })() : null));
    if (qAPI && qAPI.onNpcTalked) {
      qAPI.onNpcTalked(player, npcId);
    }
    var q = player.quests;
    // Đợt M2: hội thoại mở đầu — đối thoại kịch bản Mã Tam (đóng hội thoại
    // thì bắt đầu trận), đối thoại nội tâm (không hiệu ứng), cửa hàng phàm
    // nhân, lão già tuyến giả mạo tông chủ.
    var mdTalk = getMoDauAPI();
    if (mdTalk) {
      if (npcId === 'npc_matam_intro_matam1' || npcId === 'npc_matam_intro_matam2' ||
          npcId === 'npc_matam_intro_matam3' || npcId === 'npc_matam_intro_matam4') {
        modauBeginBattle(npcId.replace('npc_matam_intro_', ''));
        return;
      }
      if (npcId === 'npc_matam' || npcId === 'modau_inner') return;
      if (npcId === 'npc_cho_cui') {
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openModauShop) window.GameUI.openModauShop('cho');
        return;
      }
      if (npcId === 'npc_banh_bao') {
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openModauShop) window.GameUI.openModauShop('banh');
        return;
      }
      if (npcId === 'npc_hieu_thuoc') {
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openModauShop) window.GameUI.openModauShop('thuoc');
        return;
      }
      if (npcId === 'npc_lao_gia') {
        modauTalkLaoGia();
        return;
      }
    }
    if (npcId === 'npc_linhnhi') {
      // Đợt M2: mỗi lần nói chuyện với Linh Nhi (trước cổng) đều bật chế độ
      // đi theo; cột mốc Hộ Muội đã kể thì đánh dấu đã nghe.
      if (mdTalk) {
        mdTalk.onEvent(player, 'talk:npc_linhnhi');
        var lnLines = mdTalk.getLinhNhiLines(player);
        if (lnLines && lnLines.pendingMilestone) mdTalk.acknowledgeMilestone(player, lnLines.pendingMilestone);
      }
      // BANHBAO-FIX 2026-12-26: bước Cho Linh Nhi Ăn — nói chuyện là cho
      // luôn nếu có bánh; hết bánh thì quay bước về Mua Bánh Bao.
      var mdStFeed = mdTalk && mdTalk.ensureState(player);
      if (mdStFeed && mdStFeed.step === 'feed' && stateAPI) {
        if (stateAPI.hasItemInBag(player, 'banh-bao', 1)) {
          applyModauUse('banh-bao', 'linhnhi');
        } else {
          mdStFeed.step = 'buy';
          mdStFeed.progress.bought = false;
          stateAPI.savePlayer(player);
          if (typeof window !== 'undefined' && window.GameUI) {
            window.GameUI.refreshHUD();
            window.GameUI.showToast('Hết Bánh Bao rồi — quay lại sạp bánh bao thành Tây Lương mua thêm nhé.');
          }
        }
      }
      if (!talkedLinhnhiBefore) {
        q.talked_linhnhi = true;
        q.current = 'hunt';
        q.thaotinhKills = 0;
        q.huntCompleted = false;
        if (stateAPI) stateAPI.savePlayer(player);
        if (audioAPI) audioAPI.playChime();
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.refreshHUD();
          // Đợt M2: người chơi mới bắt đầu kỷ nguyên phàm nhân (chặt củi),
          // không phải săn Thảo Tinh; save cũ đã qua cổng vẫn hiện bước cũ.
          var mdFirst = mdTalk && mdTalk.ensureState(player);
          window.GameUI.showToast((mdFirst && !mdFirst.gatePassed)
            ? 'Nhiệm vụ mới: Chặt 3 Bó Củi ở rừng sau miếu'
            : 'Nhiệm vụ mới: Săn Thảo Tinh ở Rừng Độc (0/5)');
        }
      } else if (mdTalk && mdTalk.canStartSiege(player) && currentMapId === 'mieu_hoang') {
        // Đợt M2: đã kiểm trắc + nói chuyện Linh Nhi tại miếu -> mời thủ miếu.
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openModauSiegeStart) {
          window.GameUI.openModauSiegeStart();
        }
      } else if (q.huntCompleted && (q.sectStage || 0) === 0) {
        q.sectStage = 1;
        if (stateAPI) stateAPI.savePlayer(player);
        if (audioAPI) audioAPI.playChime();
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.refreshHUD();
          window.GameUI.showToast('Nhiệm vụ mới: Báo danh ở Lối Vào tông môn');
        }
      }
    } else if (npcId === 'npc_tiepdan') {
      if ((q.sectStage || 0) === 1) {
        q.sectStage = 2;
        if (stateAPI) stateAPI.savePlayer(player);
        if (audioAPI) audioAPI.playChime();
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.refreshHUD();
          window.GameUI.showToast('Nhiệm vụ mới: Diện kiến Chưởng Môn ở Đại Điện');
        }
        // Nhận nhiệm vụ tông môn đầu tiên: tông môn cấp ngay Kiếm Đệ Tử (toast kiếm hiện sau cùng)
        grantStarterSword(true);
      }
    } else if (npcId === 'npc_chuongmon') {
      // Đợt M2: kiểm trắc linh căn (sau trận Mã Tam, trước mọi bước tông
      // môn) — chỉ ghi dấu, không đổi sectStage, không mở Linh Thạch.
      if (mdTalk && mdTalk.canKiemTrac(player)) {
        mdTalk.applyKiemTrac(player);
        if (stateAPI) stateAPI.savePlayer(player);
        if (audioAPI) audioAPI.playChime();
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.refreshHUD();
          window.GameUI.showToast('Kiểm trắc xong: Ngũ Hành tạp linh căn. Đêm nay thủ miếu cùng Linh Nhi.');
        }
      } else if ((q.sectStage || 0) === 2) {
        q.sectStage = 3;
        player.linhThach = (player.linhThach || 0) + 20;
        if (audioAPI) audioAPI.playChime();
        spawnFloatingText('+20 Linh Thạch', player.x, player.y - 35, '#ffe9a8');
        if (stateAPI) stateAPI.savePlayer(player);
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.refreshHUD();
          window.GameUI.showToast('Nhiệm vụ mới: Nhận lệnh từ Chấp Sự');
        }
      }
    } else if (npcId === 'npc_chapsu') {
      if ((q.sectStage || 0) === 3) {
        q.sectStage = 4;
        if (!q.mainStage) q.mainStage = 1;
        // Đợt E2: mở khóa Túi Trữ Vật khi vào tông môn.
        if (typeof window !== 'undefined' && window.GameTuiKho && window.GameTuiKho.grantStorageContainer) {
          window.GameTuiKho.grantStorageContainer(player);
        }
        // Đợt E1 Lớp 2: kiểm tra thiếu đồ khi nhận nhiệm vụ chính đầu tiên.
        try {
          var tbAPI2 = (typeof window !== 'undefined' && window.GameTrangBi) ? window.GameTrangBi : (typeof global !== 'undefined' && global.GameTrangBi ? global.GameTrangBi : (typeof require !== 'undefined' ? require('./trangbi.js') : null));
          if (tbAPI2 && tbAPI2.onMainQuestReceived) tbAPI2.onMainQuestReceived(player, 1);
          if (tbAPI2 && tbAPI2.onMainStageAdvanced) tbAPI2.onMainStageAdvanced(player, 1);
        } catch (e) {}
        player.linhThach = (player.linhThach || 0) + 30;
        if (audioAPI) audioAPI.playChime();
        spawnFloatingText('+30 Linh Thạch', player.x, player.y - 35, '#ffe9a8');
        if (stateAPI) stateAPI.savePlayer(player);
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.refreshHUD();
          window.GameUI.showToast('Nhập môn hoàn thành! Đài Truyền Tống phía đông nam đã mở.');
        }
        // Đợt JOYFIX: lưới an toàn cấp kiếm — mốc này kích hoạt nhiệm vụ chính
        // đầu tiên "Rèn Luyện Căn Bản" (mainStage 1); nếu vì bất kỳ lý do gì lần
        // cấp ở Tiếp Dẫn chưa chạy (save cũ, đường thoại khác), cấp ngay tại đây
        // để đệ tử mới luôn có Kiếm Đệ Tử khi bắt đầu nhiệm vụ căn bản. Hàm cấp
        // tự khóa một lần duy nhất nên gọi trùng vô hại.
        grantStarterSword(true);
        // Đợt ELDER (Bui 01:32): Chấp Sự hướng dẫn tân đệ tử tới gặp Trưởng Lão Dược Điền học pháp quyết
        if (!q.elderQuest) {
          q.elderQuest = { stage: 1, demoDone: false, completed: false };
        }
      } else if ((q.sectStage || 0) >= 4) {
        // Đợt M2: giao Thư Gửi cho Chấp Sự (tuyến giả mạo tông chủ kỳ 1) —
        // không đổi sectStage/mainStage; xong thì hiện cả hai lời kể.
        var mdDeliver = mdTalk ? mdTalk.deliverLetter(player) : null;
        if (mdDeliver && mdDeliver.ok) {
          if (stateAPI) stateAPI.removeItemFromBag(player, 'thu-gui', 1);
          player.linhThach = (player.linhThach || 0) + (mdDeliver.rewardLt || 10);
          spawnFloatingText('+' + (mdDeliver.rewardLt || 10) + ' Linh Thạch', player.x, player.y - 35, '#ffe9a8');
          if (audioAPI) audioAPI.playChime();
          if (stateAPI) stateAPI.savePlayer(player);
          if (typeof window !== 'undefined' && window.GameUI) {
            window.GameUI.refreshHUD();
            if (window.GameUI.openModauTwoTales) window.GameUI.openModauTwoTales(mdDeliver.rewardLt || 10);
          }
          return;
        }
        if (q.mainStage === 8) {
          var countItem = function (id) {
            return stateAPI ? stateAPI.countItemInBag(player, id) : 0;
          };
          var c1 = countItem('linh-chi-rung');
          var c2 = countItem('bang-tuy');
          var c3 = countItem('hoa-tinh-tho');
          var c4 = countItem('nguyen-tinh-moc');
          var c5 = countItem('nguyen-tinh-thuy');
          var lt = player.linhThach || 0;
          if (c1 >= 3 && c2 >= 1 && c3 >= 2 && c4 >= 1 && c5 >= 1 && lt >= 200) {
            refineTrucCoDan();
          }
        }
      }
    } else if (npcId === 'npc_truonglao_duocdien') {
      // Đợt ELDER (Bui 01:32 & Chốt 01:52): Tương tác với Trưởng Lão Dược Điền tại Ruộng Linh Mễ
      if ((q.sectStage || 0) >= 4) {
        if (!q.elderQuest) {
          q.elderQuest = { stage: 2, demoDone: false, completed: false };
        } else if (q.elderQuest.stage === 1) {
          q.elderQuest.stage = 2;
        }
        if (stateAPI) stateAPI.savePlayer(player);
      }
    }
  }

  function executeInteractableAction(it) {
    if (!it || !it.action) return;
    // Đợt M2: điểm đối đầu Mã Tam, gia viên, thiền định, vật chứng.
    if (it.action === 'modau_matam_house') { modauTriggerBattle('matam1'); return; }
    if (it.action === 'modau_ambush') { modauTriggerBattle('matam2'); return; }
    if (it.action === 'modau_temple_front') {
      var mdFront = getMoDauAPI();
      var stFront = mdFront ? mdFront.ensureState(player) : null;
      modauTriggerBattle(stFront && stFront.step === 'matam4' ? 'matam4' : 'matam3');
      return;
    }
    if (it.action === 'modau_giavien') {
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openModauGiaVien) window.GameUI.openModauGiaVien();
      return;
    }
    if (it.action === 'modau_meditate') { modauToggleMeditate(); return; }
    if (it.action === 'modau_fake_evidence') { modauPickupEvidence(); return; }
    switch (it.action) {
      case 'temple_door':
        triggerLockedDoorToast();
        break;
      // Đợt P2H (15§6): đào kho báu tại điểm đào của bản đồ đang giữ.
      // Điểm này do p2h.js cắm vào mapData.interactables; mọi kiểm tra
      // (đúng vùng, đúng khoảng cách, có bản đồ) nằm trong module.
      case 'p2h_dig':
        if (typeof window !== 'undefined' && window.GameP2H && window.GameP2H.dig) {
          // Sửa P2H-VERIFY-2: đào thất bại thì báo lý do, không im lặng.
          var p2hDigRes = window.GameP2H.dig(player, it);
          if (p2hDigRes && !p2hDigRes.ok && p2hDigRes.msg && window.GameUI && window.GameUI.showToast) {
            window.GameUI.showToast(p2hDigRes.msg);
          }
        }
        break;
      case 'door_enter':
        if (it.targetMap) {
          switchMap(it.targetMap, it.targetSpawn || { x: 600, y: 690 });
        }
        break;
      case 'teleport':
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openTeleportModal) {
          window.GameUI.openTeleportModal();
        }
        break;
      case 'restore_spring':
        var now = Date.now();
        var last = player.lastSpringUse || 0;
        var cdMs = (it.cooldownSec || 60) * 1000;
        if (now - last < cdMs) {
          var remSec = Math.ceil((cdMs - (now - last)) / 1000);
          if (typeof window !== 'undefined' && window.GameUI) {
            window.GameUI.showToast('Linh tuyền đang tích tụ linh khí (' + remSec + 's)');
          }
          return;
        }
        player.lastSpringUse = now;
        player.hp = player.hpMax;
        player.linhLuc = player.linhLucMax;
        spawnFloatingText('Khí huyết & Linh lực đầy!', player.x, player.y - 35, '#7ce898');
        if (audioAPI) audioAPI.playChime();
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.refreshHUD();
          window.GameUI.showToast('Đã hồi phục toàn bộ Khí Huyết và Linh Lực');
        }
        break;
      case 'meditate':
        // Đợt P2A: Đả Tọa / Linh Nhãn = CHẾ ĐỘ THIỀN THẬT (không còn hồi đầy
        // một lần): khóa di chuyển/đánh, hồi linh lực ×MEDITATE_REGEN_MULT,
        // thổ nạp tu vi theo đất, tự đứng dậy khi trúng đòn/quái aggro/bấm đi.
        // Bấm lần nữa = đứng dậy.
        if (meditation) {
          stopMeditation('manual');
          break;
        }
        startMeditation(it);
        // Đợt T1: đả tọa tại điểm này trong lúc ở tầng 3 = hoàn thành tiểu
        // bình cảnh NGỘ ĐẠO của mốc 3->4 (hồ sơ 06: "lên linh mạch đả tọa
        // ngộ đạo 1 lần tại điểm linh mạch").
        if (typeof window !== 'undefined' && window.GameTieuMoc && window.GameTieuMoc.noteNgoDao) {
          window.GameTieuMoc.noteNgoDao(player);
        }
        break;
      case 'rest_inn':
        player.hp = player.hpMax;
        player.linhLuc = player.linhLucMax;
        spawnFloatingText('Hồi phục hoàn toàn!', player.x, player.y - 35, '#7ce898');
        if (audioAPI) audioAPI.playChime();
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.refreshHUD();
          window.GameUI.showToast('Nghỉ ngơi tại nhà trọ: Khí Huyết và Linh Lực đã tràn đầy');
        }
        break;
      case 'notice_board':
        if (typeof window !== 'undefined' && window.GameBiCanh && window.GameUI) {
          var nb = window.GameBiCanh.getNoticeBoardData(player);
          window.GameUI.showToast('Bảng Sự Kiện tuần: sự kiện sắp nhất còn ' + Math.round((nb.countdown || 0) / 60000) + ' phút. '
            + (window.GameP2I && window.GameP2I.noticeLine ? window.GameP2I.noticeLine() : ''));
        } else if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Bảng Sự Kiện tuần' + (window.GameP2I && window.GameP2I.noticeLine ? '. ' + window.GameP2I.noticeLine() : ''));
        }
        break;
      case 'board_town':
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openBountyBoardModal) {
          window.GameUI.openBountyBoardModal('board_town');
        }
        break;
      case 'board_sect':
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openBountyBoardModal) {
          window.GameUI.openBountyBoardModal('board_sect');
        }
        break;
      case 'dan_lo':
        // Đợt DANMAP: Đan Lô riêng trên map Phòng Luyện Đan
        // Tới gần + tương tác mở bảng Luyện Đan đúng lò môn phái (furnace: 'dan-phong')
      case 'dan_phong':
        // Đợt DANPHONG: Lò Đan ở khu dược Tông Môn — mở bảng Đan Phòng (thẻ Luyện Đan)
        if (typeof window !== 'undefined' && window.GameDanPhong && window.GameDanPhong.openPanel) {
          window.GameDanPhong.openPanel('refine');
        }
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.showToast) {
          window.GameUI.showToast('Đan Lô Tông Môn — Linh hỏa ổn định, mở lò luyện đan');
        }
        break;
      case 'danphong_board':
        // Đợt DANMAP: Bảng Nhiệm Vụ Đan Phòng
        if (typeof window !== 'undefined' && window.GameDanPhong && window.GameDanPhong.openPanel) {
          window.GameDanPhong.openPanel('board');
        }
        break;
      case 'detox_mat':
        // Đợt DANMAP: Bồ Đoàn Tịnh Tâm — tiêu độc đan (D2 detoxRest)
        var ldAPI = (typeof window !== 'undefined' && window.GameLuyenDan) ? window.GameLuyenDan : null;
        if (ldAPI && ldAPI.detoxRest) {
          var beforeD = ldAPI.getDanDoc ? ldAPI.getDanDoc(player) : 0;
          ldAPI.detoxRest(player, 120);
          var afterD = ldAPI.getDanDoc ? ldAPI.getDanDoc(player) : 0;
          if (beforeD > 0) {
            spawnFloatingText('Đan độc -' + (beforeD - afterD), player.x, player.y - 35, '#86efac');
            if (audioAPI) audioAPI.playChime();
            if (typeof window !== 'undefined' && window.GameUI) {
              window.GameUI.showToast('Tịnh tọa bồ đoàn: Đan độc đã tiêu tán (còn ' + afterD + ')');
            }
          } else {
            if (typeof window !== 'undefined' && window.GameUI) {
              window.GameUI.showToast('Kinh mạch thanh tịnh, không có đan độc');
            }
          }
        } else {
          if (typeof window !== 'undefined' && window.GameUI) {
            window.GameUI.showToast('Bồ đoàn tịnh tâm tu luyện');
          }
        }
        break;
      case 'door_exit':
        if (it.targetMap) {
          switchMap(it.targetMap, it.targetSpawn || { x: 850, y: 590 });
        }
        break;
      case 'dan_phong':
        // Đợt DANPHONG / DANMAP: Lò Đan ở khu dược Tông Môn — mở bảng Đan Phòng hoặc chuyển vào map
        if (it && it.targetMap) {
          switchMap(it.targetMap, it.targetSpawn || { x: 600, y: 700 });
        } else if (typeof window !== 'undefined' && window.GameDanPhong && window.GameDanPhong.openPanel) {
          window.GameDanPhong.openPanel('refine');
        }
        break;
      case 'lo_ren':
        // Đợt N1: Lò Rèn Tông Môn — mở bảng Luyện Khí (thẻ Luyện Khí)
        if (typeof window !== 'undefined' && window.GameN1UI && window.GameN1UI.openPanel) {
          window.GameN1UI.openPanel('forge');
        }
        break;
      case 'bang_don_hang':
        // Đợt N1: Bảng Đơn Hàng NPC — mở bảng Luyện Khí (thẻ Đơn Hàng)
        if (typeof window !== 'undefined' && window.GameN1UI && window.GameN1UI.openPanel) {
          window.GameN1UI.openPanel('orders');
        }
        break;
      case 'n1_gather':
        // Đợt N1: điểm hành nghề trên map thật
        executeN1Gather(it);
        break;
      case 'practice_dummy':
        var stats = stateAPI ? stateAPI.deriveStats(player.paths, player.equipment, undefined, player) : { attack: 10 };
        var dmg = Math.round(stats.attack * (0.9 + Math.random() * 0.2));
        player.dir = getDirFromVelocity(it.x - player.x, it.y - player.y);
        if (audioAPI) audioAPI.playSlash();
        visualEffects.push({
          type: 'slash_crescent',
          x: player.x,
          y: player.y - 25,
          targetX: it.x,
          targetY: it.y - 15,
          timer: 0.22,
          duration: 0.22
        });
        spawnFloatingText(dmg + '', it.x, it.y - 35, '#ffffff');
        break;
      case 'locked_portal':
        // Đợt BI-CANH-VO-HAN (Bui lệnh 19:36 2026-11-24): Phong Ấn Bí Cảnh
        // mở modal vào Bí Cảnh Vô Hạn (map sinh ngẫu nhiên mỗi tầng) thay
        // cho toast cũ "mở theo sự kiện — đợt sau".
        if (audioAPI) audioAPI.playDoorKnock();
        if (typeof window !== 'undefined' && window.GameVoHan && window.GameVoHan.openEntry) {
          window.GameVoHan.openEntry();
        } else if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Bí cảnh mở theo sự kiện — đợt sau');
        }
        break;
      case 'vohan_exit':
        // Đợt BI-CANH-VO-HAN: Cổng Tầng Sau — chỉ mở khi dọn sạch quái tầng.
        if (typeof window !== 'undefined' && window.GameVoHan && window.GameVoHan.onExitPortal) {
          window.GameVoHan.onExitPortal();
        }
        break;
      case 'vohan_chest':
        // Đợt BI-CANH-VO-HAN: Rương Bí Cảnh — mở 1 lần/tầng.
        if (typeof window !== 'undefined' && window.GameVoHan && window.GameVoHan.onChest) {
          window.GameVoHan.onChest(it);
        }
        break;
      case 'locked_arena':
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Luận võ mở ở đợt sau');
        }
        break;
      // Đợt P2C: Tháp Thí Luyện — mọi logic leo tháp nằm trong js/thap-tu-luyen.js
      // (module tự sinh quái qua EngineAPI.tower, tự dừng khi gục/chuyển map).
      // Ở đây chỉ mở cửa tháp + bảng tuần, không đụng luật chết/rơi đồ.
      case 'thap_enter':
        if (typeof window !== 'undefined' && window.GameThap && window.GameThap.enterTower) {
          window.GameThap.enterTower();
        }
        break;
      case 'thap_board':
        if (typeof window !== 'undefined' && window.GameThap && window.GameThap.openBoard) {
          window.GameThap.openBoard();
        }
        break;
      case 'luan_vo':
        if (typeof window !== 'undefined' && window.GameLuanVo && window.GameLuanVo.openModal) {
          window.GameLuanVo.openModal();
        }
        break;
      default:
        break;
    }
  }

  // ============================================================
  // Đợt N1: THU THẬP TẠI ĐIỂM HÀNH NGHỀ (đốn củi / đào khoáng / câu cá)
  // Đợt N1FIX (§8.5): hồi chiêu lưu bền trong player.n1GatherReadyTimes.
  // ============================================================
  // Store hồi chiêu đang dùng: bền trong save khi có player, lùi về biến
  // phiên khi chưa có player/store (khung hình đầu, trước khi nạp save).
  function n1ReadyTimesStore() {
    if (typeof player !== 'undefined' && player && player.n1GatherReadyTimes &&
        typeof player.n1GatherReadyTimes === 'object') {
      return player.n1GatherReadyTimes;
    }
    return n1ReadyTimes;
  }

  function executeN1Gather(it) {
    if (!it || !player) return;
    if (typeof window === 'undefined' || !window.GameN1 || !window.GameN1.executeGatherAction) return;
    // Không truyền tracker: module tự dùng store bền player.n1GatherReadyTimes
    // (ensureState chạy bên trong executeGatherAction trước khi đọc store).
    var res = window.GameN1.executeGatherAction(player, it.nodeId);
    if (!res || !res.ok) {
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast((res && res.msg) || 'Không thu thập được.');
      }
      return;
    }
    for (var i = 0; i < (res.items || []).length; i++) {
      var g = res.items[i];
      spawnFloatingText('+' + g.count + ' ' + g.name, player.x, player.y - 35 - i * 18, '#7ce898');
    }
    if (res.expResult) {
      spawnFloatingText('+' + (res.expResult.gainedExp || 0) + ' EXP ' + (res.expResult.profName || ''), player.x, player.y - 60, '#ffe9a8');
      if (res.expResult.leveledUp && typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Nghề ' + (res.expResult.profName || '') + ' lên cấp ' + res.expResult.currentLevel + '!');
      }
    }
    if (audioAPI) audioAPI.playPickup();
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.refreshHUD();
    }
  }

  function executeHarvestNode(node) {
    if (!node || !player) return;
    var nowSec = performance.now() / 1000;
    var readyAt = harvestReadyTimes[node.id] || 0;
    if (nowSec < readyAt) {
      // Đợt CHOPWOOD: đang vung nhát vào chính cây này thì im lặng — cây
      // đang bị chặt, không phải đang mọc lại.
      if (pendingChop && pendingChop.node.id === node.id) return;
      var remSec = Math.ceil(readyAt - nowSec);
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(node.itemId === 'bo-cui'
          ? 'Gốc củi đang mọc lại (' + remSec + 's)'
          : 'Linh dược đang lớn (' + remSec + 's)');
      }
      return;
    }
    // Đợt M2: điểm hái Linh Thạch còn khóa thì không hái được — chặn rò
    // Linh Thạch qua hái (vd. mỏ Sơn Cốc) trước đêm oán linh; không tiêu
    // thời gian hồi của điểm hái.
    if (node.itemId === 'linh-thach') {
      var mdHarv = getMoDauAPI();
      if (mdHarv && mdHarv.isLinhThachLocked(player)) {
        modauToast('Linh Thạch còn khóa — qua đêm oán linh mới nhận được');
        return;
      }
    }
    // Đợt CHOPWOOD/AXE: chặt củi thì vung dải RÌU rồi mới nhận củi ở khoảnh
    // khắc trúng (updateChopSwing); đang vung nhát khác thì chờ, atlas rìu
    // chưa nạp thì lùi về hái tức thời cũ.
    if (node.itemId === 'bo-cui') {
      if (pendingChop) return;
      if (startChopSwing(node, nowSec)) return;
    }
    harvestReadyTimes[node.id] = nowSec + (node.respawnSec || 90);
    if (!player.stats) player.stats = { playSec: 0, kills: 0, bossKills: 0, harvests: 0, refines: 0 };
    player.stats.harvests = (player.stats.harvests || 0) + 1;

    if (node.itemId === 'linh-thach') {
      var min = node.countMin || 3;
      var max = node.countMax || 5;
      var count = min + Math.floor(Math.random() * (max - min + 1));
      player.linhThach = (player.linhThach || 0) + count;
      spawnFloatingText('+' + count + ' Linh Thạch', player.x, player.y - 35, '#ffe9a8');
    } else {
      var countItem = node.count || 1;
      if (stateAPI) stateAPI.addItemToBag(player, node.itemId, countItem);
      var def = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS[node.itemId] : null;
      var name = def ? def.name : (node.name || node.itemId);
      spawnFloatingText('+' + countItem + ' ' + name, player.x, player.y - 35, '#7ce898');
    }

    // P2E: hái một điểm dược liệu tính là việc ngày (mỏ Linh Thạch không tính).
    if (node.itemId !== 'linh-thach' && typeof window !== 'undefined' && window.GameHoatDong) {
      window.GameHoatDong.note(player, 'herb');
    }

    // Đợt N1: hái dược liệu sẵn có cũng luyện nghề Hái Thuốc (thiết kế
    // §3.3 — nghề này không có điểm N1 riêng). Chỉ cộng EXP, không đổi
    // lượng đồ, hồi chiêu hay âm thanh của điểm hái. Chỉ báo khi lên cấp.
    try {
      var herbExp = { 'la-thanh-tuy': 15, 'hoa-giai-doc': 15, 'bang-tinh': 25, 'linh-chi-rung': 25 };
      if (herbExp[node.itemId] && typeof window !== 'undefined' && window.GameN1 && window.GameN1.addProfessionExp) {
        var herbRes = window.GameN1.addProfessionExp(player, 'herbalism', herbExp[node.itemId]);
        if (herbRes && herbRes.leveledUp && window.GameUI) {
          window.GameUI.showToast('Nghề Hái Thuốc lên cấp ' + herbRes.currentLevel + '!');
        }
      }
    } catch (e) {}

    // Đợt V1 chặng 1: hái Hoa Giải Độc có âm riêng (chuông nhẹ), các điểm
    // hái khác giữ âm nhặt thường.
    if (audioAPI) {
      if (node.itemId === 'hoa-giai-doc' && audioAPI.playFlowerHarvest) audioAPI.playFlowerHarvest();
      else audioAPI.playPickup();
    }
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.refreshHUD();
    }
    // Đợt M2: chặt củi đẩy bước tân thủ (3 bó -> bán ở chợ).
    if (node.itemId === 'bo-cui') {
      var mdChop = getMoDauAPI();
      if (mdChop) {
        var chopEv = mdChop.onEvent(player, 'chop');
        if (chopEv && chopEv.advanced) {
          var chopTarget = getQuestTargetInfo();
          modauChime();
          modauToast('Nhiệm vụ mới: ' + (chopTarget && chopTarget.title ? chopTarget.title : 'Bán Củi Ở Chợ'));
          if (stateAPI) stateAPI.savePlayer(player);
          modauRefreshHUD();
        }
      }
    }

    // Đợt ƯU TIÊN: hái Linh Chi Sau Núi ở mainStage 8 thì toán phục kích
    // Huyết Bạc Cung ập tới (xem maybeTriggerTrucCoAmbush ngay dưới).
    maybeTriggerTrucCoAmbush(node);
  }

  // ==========================================================================
  // Đợt ƯU TIÊN (2026-11-23) — TOÁN PHỤC KÍCH HUYẾT BẠC CUNG (chương 8)
  // Hái Linh Chi Sau Núi ở Sơn Cốc trong giai đoạn mainStage 8 thì 3 thích
  // khách ập tới. Mẫu quái: tay_chan_matam (hình người sẵn có, đổi tên tối
  // thiểu) — không tạo species mới. Diệt cả toán → rơi CHẮC CHẮN 1 Yêu Đan
  // cấp 1 (cộng thẳng vào túi trong handleMonsterDeath, không qua rollDrops
  // — CẤM sửa rollDrops). Chết/chạy trước khi lấy được đan thì hái lại
  // Linh Chi Sau Núi (điểm hồi 300s) để gọi toán mới.
  // ==========================================================================
  function liveAmbushCount() {
    var n = 0;
    for (var i = 0; i < fieldMonsters.length; i++) {
      var fm = fieldMonsters[i];
      if (fm && fm.ambushTag === 'huyet-bac-cung' && fm.hp > 0 && fm.state !== 'dead') n++;
    }
    return n;
  }

  function spawnTrucCoAmbush() {
    if (!monstersAPI || !monstersAPI.createMonster || !player) return null;
    var spawned = [];
    var spots = [
      { x: 980, y: 300 },
      { x: 900, y: 400 },
      { x: 1060, y: 420 }
    ];
    for (var i = 0; i < spots.length; i++) {
      var m = monstersAPI.createMonster('tay_chan_matam', spots[i].x, spots[i].y, 980, 380, {
        state: 'aggro',
        spawnGraceTimer: 0.5
      });
      m.mapId = currentMapId;
      m.name = 'Thích Khách Huyết Bạc Cung';
      m.ambushTag = 'huyet-bac-cung';
      // Đợt ƯU TIÊN: toán phục kích là sự kiện một lần — không hồi sinh
      // (tái dùng cờ không-hồi-sinh sẵn có của trận kịch bản, tránh biến
      // toán phục kích thành điểm farm tu vi lặp lại mỗi 60s).
      m._modauNoRespawn = true;
      fieldMonsters.push(m);
      spawned.push(m);
    }
    return spawned;
  }

  function maybeTriggerTrucCoAmbush(node) {
    if (!node || node.itemId !== 'linh-chi-sau-nui') return false;
    if (!player || currentMapId !== 'son-coc') return false;
    if (!player.quests || player.quests.mainStage !== 8) return false;
    if (stateAPI && stateAPI.hasItemInBag && stateAPI.hasItemInBag(player, 'yeu-dan-cap-1', 1)) return false;
    if (liveAmbushCount() > 0) return false;
    var spawned = spawnTrucCoAmbush();
    if (!spawned || !spawned.length) return false;
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast('Phục kích! Toán thích khách Huyết Bạc Cung ập tới — diệt cả toán để lấy Yêu Đan cấp 1!');
    }
    spawnFloatingText('PHỤC KÍCH HUYẾT BẠC CUNG!', player.x, player.y - 60, '#ff6b5c');
    return true;
  }

  // Đợt ƯU TIÊN (sửa buff 2026-11-23, Bui duyệt): người chơi có đang đứng
  // trong khu vực phong của mình trên Đỉnh Tiên Môn không — điều kiện duy
  // nhất của buff thiền +25% tu vi thổ nạp (số tạm). Buff săn quái cũ đã
  // gỡ (Đỉnh Tiên Môn không có quái nên không kích hoạt được).
  // Hệ số lấy từ js/phong.js PEAK_MEDITATE_BUFF qua peakMeditateMult().
  function isInOwnPeakZone() {
    if (!player || !player.peak || currentMapId !== 'dinh-tien-mon') return false;
    if (!mapData || !mapData.zones) return false;
    for (var i = 0; i < mapData.zones.length; i++) {
      var z = mapData.zones[i];
      if (z.id === player.peak.zoneId && z.rect) {
        return player.x >= z.rect.x && player.x <= z.rect.x + z.rect.w &&
          player.y >= z.rect.y && player.y <= z.rect.y + z.rect.h;
      }
    }
    return false;
  }

  // Đợt ƯU TIÊN (sửa buff 2026-11-23): hệ số tu vi thiền trong khu phong.
  // Trong khu phong ĐÃ LẬP của chính mình: 1 + PEAK_MEDITATE_BUFF (+25%,
  // số tạm, chờ Bui chốt — hằng số nằm ở js/phong.js, engine chỉ đọc).
  // Ngoài khu phong: 1 — tỉ lệ/luật thiền P2A giữ nguyên.
  function peakMeditateMult() {
    if (!isInOwnPeakZone()) return 1;
    var b = 0.25;
    if (typeof window !== 'undefined' && window.GamePhong &&
        typeof window.GamePhong.PEAK_MEDITATE_BUFF === 'number') {
      b = window.GamePhong.PEAK_MEDITATE_BUFF;
    }
    return 1 + b;
  }

  // ============================================================
  // NHẶT ĐỒ RƠI — hàm dùng chung cho "bước qua nhặt" và nút "Nhặt Đồ"
  // ============================================================
  function collectDropAtIndex(i, todayData) {
    var drop = groundDrops[i];
    if (!drop) return false;
    if (drop.itemId === 'linh-thach') {
      // Đợt M2: Linh Thạch còn khóa thì không nhặt được — để đồ lại trên
      // đất, không cộng, không mất lượt nhặt.
      var mdDrop = getMoDauAPI();
      if (mdDrop && mdDrop.isLinhThachLocked(player)) {
        modauToast('Linh Thạch còn khóa — qua đêm oán linh mới nhận được');
        return false;
      }
      // Tính Linh Thạch qua trần farm theo ngày (Hồ sơ 50 §7 — đợt T1: trần
      // theo ĐẠI CẢNH GIỚI của người chơi, không còn ngưỡng cứng 300/600)
      var gainedLt = stateAPI ? stateAPI.calcLinhThachGain(todayData.farmLinhThach, drop.count, player) : drop.count;
      player.linhThach = (player.linhThach || 0) + gainedLt;
      todayData.farmLinhThach += gainedLt;
      if (player.farmSession) {
        player.farmSession.linhThach += gainedLt;
      }
      spawnFloatingText('+' + gainedLt + ' Linh Thạch', player.x, player.y - 35, '#ffe9a8');
      if (audioAPI) audioAPI.playPickup();
      groundDrops.splice(i, 1);
      return true;
    }
    // Nhẫn Trữ Vật rơi từ boss: chuyển thành vật chứa, không phải vật phẩm thường.
    if (drop.itemId && drop.itemId.indexOf('nhan-tru-vat-') === 0) {
      var grade = drop.itemId.replace('nhan-tru-vat-', '');
      var tkDrop = (typeof window !== 'undefined' && window.GameTuiKho) ? window.GameTuiKho : null;
      if (tkDrop && tkDrop.grantRing) {
        var gr = tkDrop.grantRing(player, grade);
        if (gr && gr.ok) {
          spawnFloatingText('Nhận ' + (gr.container ? gr.container.name : 'Nhẫn Trữ Vật'), player.x, player.y - 35, '#ffe9a8');
          if (audioAPI) audioAPI.playChime();
          if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast('Nhận Nhẫn Trữ Vật (' + grade + ') từ boss!');
          groundDrops.splice(i, 1);
          if (stateAPI && stateAPI.savePlayer) stateAPI.savePlayer(player);
          return true;
        }
      }
    }
    // Cho vào túi trữ vật (Brief §6)
    var addResult = stateAPI ? stateAPI.addItemToBag(player, drop.itemId, drop.count) : { success: true };
    if (addResult.success) {
      var def = monstersAPI.ITEM_DEFS[drop.itemId];
      var itemName = def ? def.name : drop.itemId;
      spawnFloatingText('+' + drop.count + ' ' + itemName, player.x, player.y - 35, '#7ce898');
      if (player.farmSession && def) {
        player.farmSession.notableLoot.push(def.name);
      }
      if (audioAPI) audioAPI.playPickup();
      groundDrops.splice(i, 1);
      return true;
    }
    // Túi đầy -> để lại trên đất
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast('Túi đầy');
    }
    return false;
  }

  function collectDropsInRadius() {
    // Cách nhặt bằng nút đã chốt: nhặt TẤT CẢ đồ trong bán kính, món gần nhất trước
    if (!player) return;
    var dateKey = new Date().toISOString().slice(0, 10);
    if (!player.daily) player.daily = {};
    if (!player.daily[dateKey]) player.daily[dateKey] = { farmTuVi: 0, farmLinhThach: 0 };
    var todayData = player.daily[dateKey];
    var inRange = [];
    for (var i = 0; i < groundDrops.length; i++) {
      var d = Math.hypot(player.x - groundDrops[i].x, player.y - groundDrops[i].y);
      if (d <= ACTION_PICKUP_RADIUS) inRange.push({ drop: groundDrops[i], d: d });
    }
    inRange.sort(function (a, b) { return a.d - b.d; });
    for (var k = 0; k < inRange.length; k++) {
      var idx = groundDrops.indexOf(inRange[k].drop);
      if (idx >= 0) collectDropAtIndex(idx, todayData);
    }
  }

  // ============================================================
  // NÚT HÀNH ĐỘNG THEO NGỮ CẢNH (Đợt 2 & Đợt 3)
  // Ưu tiên: thu hái (48px) > vật tương tác (radius) > nói chuyện NPC (48px) > nhặt đồ (72px) > đánh
  // ============================================================
  function computeActionContext() {
    if (!player || !mapData) return { mode: 'attack', label: 'Đánh' };

    // 1. Ready harvest node (radius <= 48px)
    if (mapData.harvestNodes) {
      var nowSec = performance.now() / 1000;
      for (var h = 0; h < mapData.harvestNodes.length; h++) {
        var hn = mapData.harvestNodes[h];
        var isReady = nowSec >= (harvestReadyTimes[hn.id] || 0);
        if (isReady && Math.hypot(player.x - hn.x, player.y - hn.y) <= (hn.radius || 48)) {
          // Đợt CHOPWOOD: điểm củi thì nút hành động ghi "Chặt Củi", không ghi "Hái".
          return { mode: 'harvest', label: hn.itemId === 'bo-cui' ? 'Chặt Củi' : 'Hái', harvestNode: hn };
        }
      }
    }

    // 2. Interactables in radius
    if (mapData.interactables) {
      for (var i = 0; i < mapData.interactables.length; i++) {
        var it = mapData.interactables[i];
        // Đợt M2: điểm tương tác theo bước chỉ hiện đúng bước/trạng thái.
        if (!modauInteractableVisible(it)) continue;
        if (Math.hypot(player.x - it.x, player.y - it.y) <= (it.radius || 48)) {
          return { mode: 'interact', label: it.label || 'Tương Tác', interactable: it };
        }
      }
    }

    // 3. Active NPCs in interaction range
    if (mapData.npcs) {
      for (var n = 0; n < mapData.npcs.length; n++) {
        var npc = mapData.npcs[n];
        if (isNpcActive(npc) && isPlayerInNpcRange(npc)) {
          return { mode: 'talk', label: 'Nói Chuyện', npc: npc };
        }
      }
    }

    // 4. Ground drops in 72px
    for (var d = 0; d < groundDrops.length; d++) {
      if (Math.hypot(player.x - groundDrops[d].x, player.y - groundDrops[d].y) <= ACTION_PICKUP_RADIUS) {
        return { mode: 'pickup', label: 'Nhặt Đồ' };
      }
    }

    return { mode: 'attack', label: 'Đánh' };
  }

  function performContextAction() {
    if (!player || !mapData || player.hp <= 0) return;
    // Đợt P2A: đang ngồi thiền thì mọi thao tác hành động = tự đứng dậy trước
    // (bấm lần nữa mới thực hiện hành động), đúng "khóa đánh khi thiền".
    if (meditation) { stopMeditation('attack'); return; }
    if (typeof document !== 'undefined') {
      var dlg = document.getElementById('dialogue-box');
      if (dlg && !dlg.classList.contains('hidden')) return; // Đang trong hội thoại
    }
    if (autoPath.active) autoPath.active = false; // Bấm nút hành động = người chơi tự điều khiển
    var ctx = computeActionContext();
    if (ctx.mode === 'harvest' && ctx.harvestNode) { executeHarvestNode(ctx.harvestNode); return; }
    if (ctx.mode === 'interact' && ctx.interactable) { executeInteractableAction(ctx.interactable); return; }
    if (ctx.mode === 'talk' && ctx.npc) { triggerDialogue(ctx.npc); return; }
    if (ctx.mode === 'pickup') { collectDropsInRadius(); return; }

    // Đánh: mục tiêu đã chọn còn trong tầm, hoặc quái gần nhất trong tầm 60; không có thì vung kiếm theo hướng mặt
    var m = null;
    if (targetMonster && targetMonster.state !== 'dead' && targetMonster.hp > 0 &&
        Math.hypot(player.x - targetMonster.x, player.y - targetMonster.y) <= 60) {
      m = targetMonster;
    } else {
      var cands = [];
      for (var i = 0; i < fieldMonsters.length; i++) {
        var fm = fieldMonsters[i];
        if (fm.state === 'dead' || fm.hp <= 0) continue;
        cands.push(fm);
      }
      m = chooseTargetByMode(cands, 60);
    }
    if (basicAttackCd > 0) return;
    basicAttackCd = 0.45;
    if (m) {
      targetMonster = m;
      player.dir = getDirFromVelocity(m.x - player.x, m.y - player.y);
      executePlayerBasicAttack(m);
    } else {
      // Đợt SWINGFIX: vung hụt cũng đi qua nhịp vung như đòn trúng — kiếm
      // vung thật theo hướng mặt, tiếng vút + vệt chém phát tại pha ra đòn
      // trong updateBasicSwing (trước đây phát ngay lúc bấm, kiếm đứng yên).
      basicSwing = {
        timer: SWING_DURATION, duration: SWING_DURATION,
        target: null, struck: false, whiff: true, whiffDir: player.dir,
        armed: !!(player.equipment && player.equipment.weapon)
      };
      startCombatStrip(); // Đợt COMBAT-RIG: vung hụt cũng phát dải combat
      lastCombatTime = performance.now();
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('combat_action'));
    }
  }

  // ============================================================
  // NÚT TỰ TÌM ĐƯỜNG THEO NHIỆM VỤ & ĐỊNH TUYẾN ĐA CHẶNG (BFS)
  // Single Source of Truth cho Mũi tên dẫn đường, Tự tìm đường & Panel nhiệm vụ
  // ============================================================
  function getWeakestTuVi(p) {
    if (!p || !p.paths) return 0;
    var keys = ['kim', 'moc', 'thuy', 'hoa', 'tho'];
    var min = Infinity;
    for (var i = 0; i < keys.length; i++) {
      var v = (p.paths[keys[i]] && typeof p.paths[keys[i]].tuVi === 'number') ? p.paths[keys[i]].tuVi : 0;
      if (v < min) min = v;
    }
    return isFinite(min) ? min : 0;
  }

  function getQuestTargetInfo(p) {
    var pl = (p && typeof p === 'object') ? p : player;
    if (!pl && typeof Engine !== 'undefined' && Engine.getPlayer) {
      pl = Engine.getPlayer();
    }

    // Đợt P2H (15§6): DẪN ĐƯỜNG KHO BÁU TÀN ĐỒ — đứng TRƯỚC mọi bước nhiệm
    // vụ, vì đây là ý người chơi bấm "Chỉ đường" trong bảng Tàn Đồ (không
    // phụ thuộc tiến độ chuỗi chính). Module trả null khi chưa bấm, chưa có
    // bản đồ, hoặc đã tới vùng đào — lúc đó dẫn đường quay về chuỗi chính.
    // Mục tiêu chỉ tới VÙNG; tới vùng thì mũi tên tắt, người chơi tự tìm điểm đào.
    if (pl) {
      var p2hAPI = (typeof window !== 'undefined' && window.GameP2H) ? window.GameP2H : null;
      if (p2hAPI && p2hAPI.getTrackedTargetInfo) {
        var p2hTarget = p2hAPI.getTrackedTargetInfo(pl);
        if (p2hTarget) return p2hTarget;
      }
    }

    if (!pl || !pl.quests) return null;
    var q = pl.quests;
    if (!q.talked_linhnhi) {
      return { stepId: 'talk_linhnhi', stage: 0, mapId: 'mieu_hoang', kind: 'npc', npcId: 'npc_linhnhi' };
    }
    // Đợt M2: kỷ nguyên phàm nhân chèn giữa lần nói chuyện đầu và săn Thảo
    // Tinh — còn bước M2 thì dẫn tới đích M2; hết bước (qua cổng) thì trả
    // null và chuỗi cũ chảy tiếp (hunt -> sectStage).
    var mdQuest = getMoDauAPI();
    if (mdQuest) {
      var mdTarget = mdQuest.getQuestTargetInfo(pl);
      if (mdTarget) return mdTarget;
    }
    if (!q.huntCompleted) {
      return { stepId: 'hunt', stage: 0, mapId: 'rung-doc', kind: 'hunt' };
    }
    var sectStage = (q.sectStage !== undefined) ? q.sectStage : 0;
    if (sectStage === 0) {
      return { stepId: 'farewell_linhnhi', stage: 0, mapId: 'mieu_hoang', kind: 'npc', npcId: 'npc_linhnhi' };
    }
    if (sectStage === 1) {
      return { stepId: 'report_gate', stage: 1, mapId: 'tong-mon', kind: 'npc', npcId: 'npc_tiepdan' };
    }
    if (sectStage === 2) {
      return { stepId: 'meet_master', stage: 2, mapId: 'dai-dien', kind: 'npc', npcId: 'npc_chuongmon' };
    }
    if (sectStage === 3) {
      return { stepId: 'orders', stage: 3, mapId: 'tong-mon', kind: 'npc', npcId: 'npc_chapsu' };
    }

    // Đợt ELDER (Bui 01:32 & Chốt 01:52): Dẫn đường bái kiến Trưởng Lão Dược Điền tại Ruộng Linh Mễ ở Tông Môn học 4 pháp quyết
    if (sectStage >= 4 && q.elderQuest && !q.elderQuest.completed && q.elderQuest.stage < 3) {
      return {
        stepId: 'elder_herb_quest',
        stage: 4,
        mapId: 'ruong-linh-me',
        kind: 'npc',
        npcId: 'npc_truonglao_duocdien',
        x: 225,
        y: 420,
        title: 'Học Thuật Trồng Dược',
        desc: 'Tới Ruộng Linh Mễ ở Tông Môn bái kiến Trưởng Lão Dược Điền để học 4 pháp quyết.'
      };
    }

    // Đợt E4: Ưu tiên nhiệm vụ ghim từ hệ thống nhiệm vụ dạng dữ liệu (quests.js)
    var qAPI = (typeof window !== 'undefined' && window.GameQuests)
      ? window.GameQuests
      : (typeof global !== 'undefined' && global.GameQuests ? global.GameQuests : (typeof require !== 'undefined' ? (function () { try { return require('./quests.js'); } catch (e) { return null; } })() : null));
    if (qAPI && qAPI.getPinnedQuest) {
      var pinned = qAPI.getPinnedQuest(pl);
      if (pinned && pinned.def && (pinned.def.type === 'bounty_town' || pinned.def.type === 'bounty_sect')) {
        var qTarget = qAPI.getTrackedTargetInfo(pl);
        if (qTarget) return qTarget;
      }
    }

    // Đợt DANPHONG: nhiệm vụ BẢNG THU THẬP đang được theo dõi — dẫn đường
    // (mũi tên, Tự Tìm Đường, bảng theo dõi) ưu tiên chỉ tới mục tiêu của
    // nhiệm vụ bảng. Chuỗi chính không đổi bước/ngưỡng/thoại; khi nhiệm vụ
    // bảng không còn được theo dõi (đã trả, đã hủy, hoặc tắt theo dõi),
    // hàm này trả null và dẫn đường quay về chuỗi chính ngay bên dưới.
    var dpAPI = (typeof window !== 'undefined' && window.GameDanPhong)
      ? window.GameDanPhong
      : (typeof global !== 'undefined' && global.GameDanPhong ? global.GameDanPhong : null);
    if (dpAPI && dpAPI.getTrackedTargetInfo) {
      var boardTarget = dpAPI.getTrackedTargetInfo(pl);
      if (boardTarget) return boardTarget;
    }

    // Đợt V1 chặng 7: DẪN ĐƯỜNG VIỆC MỞ VÙNG THEO HỒ SƠ 01
    // (Băng Phù, sửa cầu, hộ tống, Kiếm Lệnh) — khi đang nhận và theo dõi
    // việc mở vùng nào thì mũi tên + Tự Tìm Đường dẫn dắt tới đích (qua Đài Truyền Tống nếu khác map).
    var zqAPI = (typeof window !== 'undefined' && window.GameZoneQuests)
      ? window.GameZoneQuests
      : (typeof global !== 'undefined' && global.GameZoneQuests ? global.GameZoneQuests : (typeof require !== 'undefined' ? (function () { try { return require('./zonequests.js'); } catch (e) { return null; } })() : null));
    if (zqAPI && zqAPI.getTrackedTargetInfo) {
      var zqTarget = zqAPI.getTrackedTargetInfo(pl);
      if (zqTarget) return zqTarget;
    }

    // Đợt T1: DẪN ĐƯỜNG ĐỘT PHÁ TIỂU MỐC — chỉ hoạt động khi người chơi đã
    // bấm "Chỉ đường" trong bảng Đột Phá cho một điều kiện còn thiếu (móc
    // duy nhất kiểu DANPHONG, cùng mức ưu tiên nhiệm vụ bảng): mũi tên và
    // dấu chỉ tới nguồn THẬT của món còn thiếu (bãi quái/điểm hái/Lò Đan/
    // điểm Đả Tọa/Chấp Sự), đúng bản đồ đúng cổng theo chuẩn hồ sơ 09. Khi
    // điều kiện đã đủ hoặc người chơi tắt theo dõi, móc trả null và dẫn
    // đường quay về chuỗi chính ngay bên dưới.
    var tmAPI = (typeof window !== 'undefined' && window.GameTieuMoc)
      ? window.GameTieuMoc
      : (typeof global !== 'undefined' && global.GameTieuMoc ? global.GameTieuMoc : null);
    if (tmAPI && tmAPI.getTrackedTargetInfo) {
      var tmTarget = tmAPI.getTrackedTargetInfo(pl);
      if (tmTarget) return tmTarget;
    }

    // Đợt T2: DẪN ĐƯỜNG ĐỘT PHÁ TRÚC CƠ — chỉ hoạt động khi người chơi đã
    // bấm "Chỉ đường" trong Bảng Đột Phá Trúc Cơ cho một mục còn thiếu
    // (Trúc Cơ Đan / nguyên liệu gốc): mũi tên chỉ tới nguồn THẬT của mục
    // đó. Đủ rồi hoặc tắt theo dõi thì móc trả null, dẫn đường quay về
    // chuỗi chính.
    var dpqAPI = getDotPhaAPI();
    if (dpqAPI && dpqAPI.getTrackedTargetInfo) {
      var dpTarget = dpqAPI.getTrackedTargetInfo(pl);
      if (dpTarget) return dpTarget;
    }

    // Đợt T3: DẪN ĐƯỜNG ĐỘT PHÁ KIM ĐAN — chỉ hoạt động khi người chơi đã
    // bấm "Chỉ đường" trong Bảng Đột Phá Kim Đan cho một mục còn thiếu
    // (Quy Nguyên Đan / nguyên liệu gốc): mũi tên chỉ tới nguồn THẬT của
    // mục đó (boss trấn vùng / tinh anh Hoang Mạc / Lò Đan). Đủ rồi thì
    // móc trả null, dẫn đường quay về chuỗi chính.
    var kdAPI2 = getKimDanAPI();
    if (kdAPI2 && kdAPI2.getTrackedTargetInfo) {
      var kdTarget = kdAPI2.getTrackedTargetInfo(pl);
      if (kdTarget) return kdTarget;
    }

    // Đợt M2: tuyến giả mạo tông chủ (kỳ 1-2) — dẫn đường chỉ khi chuỗi
    // M2 chính đã hết và không còn nhiệm vụ bảng/vùng/đột phá được theo
    // dõi; không bao giờ nhảy lên trước các móc trên.
    if (mdQuest && mdQuest.getFakeSectTarget) {
      var fakeTarget = mdQuest.getFakeSectTarget(pl);
      if (fakeTarget) return fakeTarget;
    }

    // Khi sectStage >= 4: Chuỗi nhiệm vụ chính (Đợt 6 - Việc 1)
    var mainStage = q.mainStage;
    if (!mainStage || mainStage === 0) {
      return { stepId: 'done', stage: 4, mapId: null, kind: 'point' };
    }

    var minTuVi = getWeakestTuVi(player);
    var hasItem = function (id, count) {
      return stateAPI ? stateAPI.hasItemInBag(player, id, count) : false;
    };

    // Tự động thăng tiến mainStage khi đạt điều kiện
    if (mainStage === 1 && minTuVi >= 30) {
      q.mainStage = 2;
      mainStage = 2;
    }
    if (mainStage === 2 && (q.nhenKills || 0) >= 3) {
      q.mainStage = 3;
      mainStage = 3;
      // Đợt ELDER (Bui 01:32): Pháp quyết chuyển hội tụ về Trưởng Lão Dược Điền sau Miếu Hoang
    }
    if (mainStage === 3 && hasItem('nguyen-tinh-moc', 1)) {
      q.mainStage = 4;
      mainStage = 4;
      // Đợt ELDER (Bui 01:32): Pháp quyết chuyển hội tụ về Trưởng Lão Dược Điền sau Miếu Hoang
    }
    if (mainStage === 4 && minTuVi >= 300) {
      q.mainStage = 5;
      mainStage = 5;
      // Đợt ELDER (Bui 01:32): Pháp quyết chuyển hội tụ về Trưởng Lão Dược Điền sau Miếu Hoang
    }
    if (mainStage === 5 && (q.bangXaKills || 0) >= 4) {
      q.mainStage = 6;
      mainStage = 6;
    }
    if (mainStage === 6 && hasItem('nguyen-tinh-thuy', 1) && hasItem('bang-tuy', 1)) {
      q.mainStage = 7;
      mainStage = 7;
    }
    if (mainStage === 7 && minTuVi >= 600) {
      q.mainStage = 8;
      mainStage = 8;
    }
    if (mainStage === 8 && hasItem('truc-co-dan', 1)) {
      q.mainStage = 9;
      mainStage = 9;
    }
    if (mainStage === 9 && (player.realm === 'Trúc Cơ Sơ Kỳ' || (minTuVi >= 900 && !hasItem('truc-co-dan', 1) && player.realm !== 'Phàm Nhân' && player.realm.indexOf('Luyện Khí') === -1))) {
      q.mainStage = 10;
      mainStage = 10;
    }

    switch (mainStage) {
      case 1:
        return {
          stepId: 'main_1',
          mainStage: 1,
          stage: 4,
          mapId: 'tong-mon',
          kind: 'point',
          x: 960,
          y: 1250,
          title: 'Rèn Luyện Căn Bản',
          desc: 'Đưa cả 5 đường tu đạt 30 tu vi (săn Rừng Độc, hái Vườn Linh Dược Sơn Cốc, đổi đan chỗ Chấp Sự).'
        };
      case 2:
        return {
          stepId: 'main_2',
          mainStage: 2,
          stage: 4,
          mapId: 'rung-doc',
          kind: 'monster',
          speciesId: 'nhen_xanh',
          title: 'Trừ Nhện Rừng Xanh',
          desc: 'Tiêu diệt 3 Nhện Rừng Xanh ở Rừng Độc Thanh Tụy.'
        };
      case 3:
        return {
          stepId: 'main_3',
          mainStage: 3,
          stage: 4,
          mapId: 'rung-doc',
          kind: 'point',
          x: 1640,
          y: 745,
          title: 'Thử Thách Cổ Thụ',
          desc: 'Hạ gục Mộc Linh Cổ Vương ở Rừng Độc và đoạt lấy Nguyên Tinh Mộc.'
        };
      case 4:
        return {
          stepId: 'main_4',
          mainStage: 4,
          stage: 4,
          mapId: 'tong-mon',
          kind: 'point',
          x: 960,
          y: 1250,
          title: 'Mở Cổng Hồ Băng',
          desc: 'Tu luyện cả 5 đường đạt 300 tu vi (Luyện Khí tầng 4) để mở cổng Hồ Băng Hàn Kính.'
        };
      case 5:
        return {
          stepId: 'main_5',
          mainStage: 5,
          stage: 4,
          mapId: 'ho-bang',
          kind: 'monster',
          speciesId: 'han_xa',
          title: 'Săn Băng Xà',
          desc: 'Tiêu diệt 4 Băng Xà (Hàn Kính Thủy Xà) tại Hồ Băng Hàn Kính.'
        };
      case 6:
        return {
          stepId: 'main_6',
          mainStage: 6,
          stage: 4,
          mapId: 'ho-bang',
          kind: 'point',
          x: 1180,
          y: 680,
          title: 'Chúa Tể Hồ Băng',
          desc: 'Hạ gục Hàn Kính Giao Vương tại Hồ Băng, thu thập Nguyên Tinh Thủy và Băng Tủy.'
        };
      case 7:
        return {
          stepId: 'main_7',
          mainStage: 7,
          stage: 4,
          mapId: 'dai-truyen-tong',
          kind: 'point',
          x: 480,
          y: 320,
          title: 'Cân Bằng Ngũ Hành',
          desc: 'Tu luyện cả 5 đường đạt 600 tu vi (Luyện Khí tầng 7) để mở cổng Mỏ Lửa Xích Diệm.'
        };
      case 8:
        // Đợt ƯU TIÊN (2026-11-23): dẫn đường theo công thức chuẩn đã duyệt —
        // hái Linh Chi Sau Núi (Sơn Cốc) → đánh toán phục kích lấy Yêu Đan
        // → hái Thanh Tâm Thảo ×3 → về Đan Phòng/Chấp Sự luyện với 30 LT.
        var countItem = function (id) {
          return stateAPI ? stateAPI.countItemInBag(player, id) : 0;
        };
        if (countItem('linh-chi-sau-nui') < 1) {
          return {
            stepId: 'main_8_linhchi_sn',
            mainStage: 8,
            stage: 4,
            mapId: 'son-coc',
            kind: 'point',
            x: 1364,
            y: 636,
            title: 'Luyện Trúc Cơ Đan',
            desc: 'Hái Linh Chi Sau Núi tại Sơn Cốc (sau núi Thanh Vân) để luyện đan.'
          };
        }
        if (countItem('yeu-dan-cap-1') < 1) {
          return {
            stepId: 'main_8_yeudan',
            mainStage: 8,
            stage: 4,
            mapId: 'son-coc',
            kind: 'point',
            x: 1364,
            y: 636,
            title: 'Luyện Trúc Cơ Đan',
            desc: 'Diệt toán phục kích Huyết Bạc Cung ở Sơn Cốc để lấy Yêu Đan cấp 1 (rơi chắc chắn).'
          };
        }
        if (countItem('thanh-tam-thao') < 3) {
          return {
            stepId: 'main_8_thanhtam',
            mainStage: 8,
            stage: 4,
            mapId: 'son-coc',
            kind: 'point',
            x: 1084,
            y: 916,
            title: 'Luyện Trúc Cơ Đan',
            desc: 'Hái Thanh Tâm Thảo tại Sơn Cốc (còn thiếu ' + (3 - countItem('thanh-tam-thao')) + ' cây) để luyện đan.'
          };
        }
        return {
          stepId: 'main_8_chapsu',
          mainStage: 8,
          stage: 4,
          mapId: 'tong-mon',
          kind: 'npc',
          npcId: 'npc_chapsu',
          title: 'Luyện Trúc Cơ Đan',
          desc: 'Đem đủ nguyên liệu và 30 Linh Thạch tới gặp Chấp Sự Đường để luyện Trúc Cơ Đan.'
        };
      case 9:
        return {
          stepId: 'main_9',
          mainStage: 9,
          stage: 4,
          mapId: 'tong-mon',
          kind: 'point',
          x: 960,
          y: 700,
          title: 'Đột Phá Trúc Cơ',
          desc: 'Đưa cả 5 đường đạt 900 tu vi (Luyện Khí viên mãn), sau đó dùng Trúc Cơ Đan để đột phá!'
        };
      default:
        // mainStage >= 10: Bước dự phòng KHÔNG BAO GIỜ TRỐNG
        return {
          stepId: 'post_main_kiem_trung',
          mainStage: 10,
          stage: 10,
          mapId: 'dai-truyen-tong',
          kind: 'point',
          x: 480,
          y: 320,
          title: 'Chinh Phục Kiếm Trủng',
          desc: 'Rèn luyện đạt Trúc Cơ Trung Kỳ để mở cổng Kiếm Trủng Vô Danh.'
        };
    }
  }

  function resolveQuestDestination(info) {
    if (!info) return null;
    var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (mapData && mapData.maps ? mapData : (typeof require !== 'undefined' ? require('./mapdata.js') : null));
    var targetMap = holder ? (holder.getMap ? holder.getMap(info.mapId) : holder.maps[info.mapId]) : mapData;

    if (info.kind === 'npc') {
      if (!targetMap || !targetMap.npcs) return null;
      for (var i = 0; i < targetMap.npcs.length; i++) {
        var n = targetMap.npcs[i];
        if (n.id === info.npcId) {
          var st = n.standTile || { x: n.feetX, y: n.feetY };
          return { x: st.x, y: st.y, radius: 26, npc: n, mapId: info.mapId };
        }
      }
      return null;
    }
    if (info.kind === 'hunt') {
      var near = getNearestLivingThaoTinh();
      if (near) return { x: near.x, y: near.y, radius: 64, mapId: 'rung-doc' };
      if (monstersAPI && monstersAPI.RUNG_DOC_PACKS) {
        for (var p = 0; p < monstersAPI.RUNG_DOC_PACKS.length; p++) {
          var pk = monstersAPI.RUNG_DOC_PACKS[p];
          if (pk.speciesId === 'thao_tinh' && pk.anchor) {
            return { x: pk.anchor.x, y: pk.anchor.y, radius: 44, mapId: 'rung-doc' };
          }
        }
      }
      return { x: 420, y: 750, radius: 64, mapId: 'rung-doc' };
    }
    if (info.kind === 'monster') {
      if (currentMapId === info.mapId && fieldMonsters && fieldMonsters.length > 0) {
        var bestM = null;
        var bestDist = Infinity;
        for (var mIdx = 0; mIdx < fieldMonsters.length; mIdx++) {
          var fm = fieldMonsters[mIdx];
          if (fm.state === 'dead' || fm.hp <= 0) continue;
          var matchSpec = (fm.speciesId === info.speciesId) ||
            (info.speciesId === 'han_xa' && fm.speciesId === 'bang_xa') ||
            (info.speciesId === 'bang_xa' && fm.speciesId === 'han_xa');
          if (matchSpec) {
            var d = Math.hypot(player.x - fm.x, player.y - fm.y);
            if (d < bestDist) {
              bestDist = d;
              bestM = fm;
            }
          }
        }
        if (bestM) {
          return { x: bestM.x, y: bestM.y, radius: 44, mapId: info.mapId };
        }
      }
      if (targetMap && targetMap.monsterPacks) {
        for (var pi = 0; pi < targetMap.monsterPacks.length; pi++) {
          var pack = targetMap.monsterPacks[pi];
          var matchPack = (pack.speciesId === info.speciesId) ||
            (info.speciesId === 'han_xa' && pack.speciesId === 'bang_xa') ||
            (info.speciesId === 'bang_xa' && pack.speciesId === 'han_xa');
          if (matchPack && pack.anchor) {
            return { x: pack.anchor.x, y: pack.anchor.y, radius: 44, mapId: info.mapId };
          }
        }
      }
      return { x: 960, y: 640, radius: 44, mapId: info.mapId };
    }
    if (info.kind === 'point' || (info.x !== undefined && info.y !== undefined)) {
      return { x: info.x, y: info.y, radius: info.radius || 32, mapId: info.mapId };
    }
    return null;
  }

  function findRoute(fromMapId, toMapId) {
    if (!fromMapId || !toMapId) return null;
    if (fromMapId === toMapId) return [fromMapId];
    var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (mapData && mapData.maps ? mapData : (typeof require !== 'undefined' ? require('./mapdata.js') : null));
    if (!holder || !holder.maps) return null;

    var queue = [[fromMapId]];
    var visited = {};
    visited[fromMapId] = true;

    while (queue.length > 0) {
      var pathArr = queue.shift();
      var node = pathArr[pathArr.length - 1];
      var m = holder.getMap ? holder.getMap(node) : holder.maps[node];
      if (!m || !m.exits) continue;

      for (var i = 0; i < m.exits.length; i++) {
        var nextHop = m.exits[i].targetMap;
        if (!nextHop) continue;
        if (nextHop === toMapId) {
          return pathArr.concat([nextHop]);
        }
        if (!visited[nextHop]) {
          visited[nextHop] = true;
          queue.push(pathArr.concat([nextHop]));
        }
      }
    }
    return null;
  }

  function findNextHopExit(fromMapId, toMapId) {
    var route = findRoute(fromMapId, toMapId);
    if (!route || route.length < 2) return null;
    var nextHopMapId = route[1];
    var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (mapData && mapData.maps ? mapData : (typeof require !== 'undefined' ? require('./mapdata.js') : null));
    var currentM = (holder && holder.getMap) ? holder.getMap(fromMapId) : mapData;
    if (!currentM || !currentM.exits) return null;

    for (var i = 0; i < currentM.exits.length; i++) {
      var ex = currentM.exits[i];
      if (ex.targetMap === nextHopMapId) {
        var x = ex.target ? ex.target.x : (ex.rect ? ex.rect.x + ex.rect.w / 2 : 0);
        var y = ex.target ? ex.target.y : (ex.rect ? ex.rect.y + ex.rect.h / 2 : 0);
        // GUIDEFIX: cổng chỉ kích hoạt khi nhân vật đứng TRONG vùng cổng (rect),
        // nên điểm dẫn đường bắt buộc phải nằm trong rect. Nếu dữ liệu cổng khai
        // target nằm ngoài rect (đã từng xảy ra: Rừng Độc khai nhầm tọa độ map
        // đích, 4 map săn khai lệch 15px) thì dẫn về tâm vùng cổng thay vì dắt
        // người chơi tới một điểm không bao giờ mở cổng được.
        if (ex.rect && (x < ex.rect.x || x > ex.rect.x + ex.rect.w || y < ex.rect.y || y > ex.rect.y + ex.rect.h)) {
          x = ex.rect.x + ex.rect.w / 2;
          y = ex.rect.y + ex.rect.h / 2;
        }
        return { exit: ex, target: { x: x, y: y }, targetMap: nextHopMapId };
      }
    }
    return null;
  }

  // Các map săn chỉ tới được bằng Đài Truyền Tống — không map nào có cổng đi
  // bộ vào chúng (chúng chỉ có cổng quay về Đài). Dùng chung cho
  // planTravelRoute và findGuidanceHop.
  var TELEPORT_ONLY_MAPS = ['ho-bang', 'mo-lua', 'hoang-mac', 'kiem-trung', 'bi-canh-ngu-hanh'];

  // HOBANGFIX (2026-11-11): hop dẫn đường NHIỆM VỤ (mũi tên + Tự Tìm Đường)
  // biết chặng truyền tống. findNextHopExit chỉ đi theo đồ thị cổng nên với
  // đích là map truyền tống nó luôn trả null — mọi mục tiêu ở Hồ Băng / Mỏ
  // Lửa / Hoang Mạc / Kiếm Trủng (nhiệm vụ chính giai đoạn 5, 6, 8; nhiệm vụ
  // bảng thu thập; chỉ đường đột phá) đều gãy: game báo "Không tìm được đường
  // sang ho-bang" và mũi tên biến mất. Luật hop đúng như tuyến di chuyển bản
  // đồ tổng quan (planTravelRoute): chưa ở Đài thì hop là cổng tới Đài gần
  // nhất; đang ở Đài thì hop là điểm đài (480,320) kèm cờ teleportToMap để
  // Tự Tìm Đường gọi truyền tống khi đã vào đủ gần.
  function findGuidanceHop(fromMapId, toMapId) {
    var hop = findNextHopExit(fromMapId, toMapId);
    if (hop) return hop;
    if (!fromMapId || !toMapId || TELEPORT_ONLY_MAPS.indexOf(toMapId) === -1) return null;
    if (fromMapId === 'dai-truyen-tong') {
      return { exit: null, target: { x: 480, y: 320 }, targetMap: toMapId, teleportToMap: toMapId };
    }
    return findNextHopExit(fromMapId, 'dai-truyen-tong');
  }

  function startAutoQuestPath(autoStarted) {
    var info = getQuestTargetInfo();
    if (!info || info.stepId === 'done') {
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Chưa có mục tiêu nhiệm vụ.');
      }
      return;
    }
    autoPath.customTarget = null; // PLOTFIELD: dẫn nhiệm vụ và dẫn tùy chỉnh không chạy cùng lúc
    autoPath.active = true;
    autoPath.autoStarted = !!autoStarted;
    autoPath.lastLegAt = 0;
    autoPath.combatStamp = lastCombatTime;
    targetMonster = null;
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.syncAutoPathButton) {
      window.GameUI.syncAutoPathButton();
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('autopath_started'));
    }
  }

  // PLOTFIELD: dẫn đường tới đích tùy chọn (không phải đích nhiệm vụ) bằng
  // đúng cơ chế Tự Tìm Đường sẵn có (chặng + cổng + truyền tống). Trả về true
  // nếu bắt đầu dẫn, false nếu đã ở đích hoặc thiếu dữ liệu.
  function startAutoPathTo(mapId, x, y, radius, label) {
    if (!player || !mapId || x === undefined || y === undefined) return false;
    if (mapId === currentMapId && Math.hypot(player.x - x, player.y - y) <= (radius || 32)) {
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.showToast) {
        window.GameUI.showToast('Bạn đang ở ' + (label || 'đích đến') + '.');
      }
      return false;
    }
    autoPath.customTarget = { stepId: 'custom', mapId: mapId, kind: 'point', x: x, y: y, radius: radius || 32, label: label || 'đích đến' };
    autoPath.active = true;
    autoPath.autoStarted = false;
    autoPath.lastLegAt = 0;
    autoPath.combatStamp = lastCombatTime;
    targetMonster = null;
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.syncAutoPathButton) {
      window.GameUI.syncAutoPathButton();
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('autopath_started'));
    }
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.showToast) {
      window.GameUI.showToast('Đang dẫn đường tới ' + (label || 'đích đến') + '...');
    }
    return true;
  }

  function cancelAutoPath(clearPath) {
    autoPath.active = false;
    autoPath.autoStarted = false;
    autoPath.customTarget = null; // PLOTFIELD: hủy dẫn đường thì xóa cả đích tùy chỉnh
    if (clearPath) {
      currentPath = [];
      pendingInteraction = null;
      if (player) player.path = currentPath;
    }
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.syncAutoPathButton) {
      window.GameUI.syncAutoPathButton();
    }
  }

  // PLOTFIELD: thanh kỹ năng hiện ở Miếu Hoang chỉ khi đứng gần ruộng Linh
  // Điền. Kiểm tra thưa (400ms) + chỉ gọi UI khi trạng thái đổi, tránh dựng
  // lại nút mỗi khung hình.
  var linhDienBarState = null;
  var lastLinhDienBarCheck = 0;
  function isNearLinhDienField() {
    if (!player || currentMapId !== 'mieu_hoang') return false;
    var ldApi = (typeof window !== 'undefined') ? window.GameLinhDien : null;
    var center = (ldApi && ldApi.FIELD_CENTER) ? ldApi.FIELD_CENTER : { x: 1395, y: 1020 };
    var radius = (ldApi && ldApi.FIELD_SKILL_RADIUS) ? ldApi.FIELD_SKILL_RADIUS : 260;
    return Math.hypot(player.x - center.x, player.y - center.y) <= radius;
  }
  function updateLinhDienSkillBarVisibility() {
    if (currentMapId !== 'mieu_hoang') { linhDienBarState = null; return; }
    var now = performance.now();
    if (now - lastLinhDienBarCheck < 400) return;
    lastLinhDienBarCheck = now;
    var near = isNearLinhDienField();
    var state = near ? 'linhdien' : 'hidden';
    if (state === linhDienBarState) return;
    linhDienBarState = state;
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.updateFarmSkillBar) {
      window.GameUI.updateFarmSkillBar(near, 'linhdien');
    }
  }
  function getLastLinhDienPlot() { return lastLinhDienPlotTouched; }

  function failAutoPath(msg) {
    cancelAutoPath(true);
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast(msg);
    }
  }

  function toggleAutoQuestPath() {
    if (autoPath.active) {
      cancelAutoPath(true);
      return;
    }
    startAutoQuestPath(false);
  }

  function updateAutoPath() {
    if (!autoPath.active || !player || !mapData) return;
    if (mapFade.alpha > 0) return; // Đang chuyển cảnh: chờ sang hẳn bản đồ mới
    // PLOTFIELD: đích dẫn đường tùy chỉnh (vd: nút "Đi nhanh tới Linh Điền")
    // ưu tiên hơn đích nhiệm vụ; hình dạng info = đích 'point' nên toàn bộ
    // logic chặng/cổng/truyền tống bên dưới chạy y hệt, không đổi.
    var info = autoPath.customTarget || getQuestTargetInfo();
    if (!info || info.stepId === 'done') { cancelAutoPath(false); return; }
    var now = performance.now();

    if (info.mapId === currentMapId) {
      var dest = resolveQuestDestination(info);
      if (!dest) { failAutoPath('Mục tiêu chưa xuất hiện, hãy thử lại sau.'); return; }
      var d = Math.hypot(player.x - dest.x, player.y - dest.y);
      if (d <= dest.radius) {
        // Đã tới nơi: dừng cạnh mục tiêu, không tự mở thoại. Đích tùy chỉnh
        // thì báo rõ tên đích (PLOTFIELD); đích nhiệm vụ giữ im lặng như cũ.
        var customLabel = autoPath.customTarget ? autoPath.customTarget.label : null;
        cancelAutoPath(false);
        if (customLabel && typeof window !== 'undefined' && window.GameUI && window.GameUI.showToast) {
          window.GameUI.showToast('Đã tới ' + customLabel + '.');
        }
        return;
      }
    }

    if (lastCombatTime > autoPath.combatStamp) {
      cancelAutoPath(true);
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Vào chiến đấu — đã dừng tự tìm đường.');
      }
      return;
    }

    if (info.mapId === currentMapId) {
      if (currentPath.length === 0 && now - autoPath.lastLegAt > 500) {
        autoPath.lastLegAt = now;
        triggerPathTo(dest.x, dest.y, null);
        if (currentPath.length === 0) failAutoPath('Không tìm được đường tới mục tiêu.');
      }
    } else {
      // HOBANGFIX: hop dẫn đường biết chặng truyền tống (findGuidanceHop).
      var hopNow = findGuidanceHop(currentMapId, info.mapId);
      if (hopNow && hopNow.teleportToMap) {
        // Đang ở Đài Truyền Tống, đích là map truyền tống: đi tới điểm đài,
        // vào đủ gần (bán kính tương tác của đài = 64, cùng chuẩn updateTravel)
        // thì truyền tống sang map đích và để Tự Tìm Đường chạy tiếp ở map mới.
        var altarDist = Math.hypot(player.x - hopNow.target.x, player.y - hopNow.target.y);
        if (altarDist <= 64) {
          if (autoPath.teleportStamp && now - autoPath.teleportStamp < 4000) return; // vừa gọi truyền tống, chờ chuyển cảnh
          autoPath.teleportStamp = now;
          teleportTo(hopNow.teleportToMap);
          if (currentMapId === 'dai-truyen-tong' && mapFade.dir === 0 && !pendingMapSwitch) {
            // teleportTo bị cổng cảnh giới chặn (đã tự hiện lý do) — dừng lặng
            cancelAutoPath(true);
          }
          return;
        }
        if (currentPath.length === 0 && now - autoPath.lastLegAt > 500) {
          autoPath.lastLegAt = now;
          triggerPathTo(hopNow.target.x, hopNow.target.y, null);
          if (currentPath.length === 0) failAutoPath('Không tìm được đường tới Đài Truyền Tống.');
        }
        return;
      }
      if (currentPath.length === 0 && now - autoPath.lastLegAt > 500) {
        if (!hopNow) { failAutoPath('Không tìm được đường sang ' + info.mapId); return; }
        autoPath.lastLegAt = now;
        triggerPathTo(hopNow.target.x, hopNow.target.y, null);
        if (currentPath.length === 0) failAutoPath('Không tìm được đường ra cổng.');
      }
    }
  }

  function findMonsterAt(wx, wy) {
    for (var i = fieldMonsters.length - 1; i >= 0; i--) {
      var m = fieldMonsters[i];
      if (m.state === 'dead') continue;
      var spec = monstersAPI.SPECIES[m.speciesId];
      var w = (spec.cellW || 72) * (spec.drawScale || 1.0);
      var h = (spec.cellH || 72) * (spec.drawScale || 1.0);
      var top = m.y - spec.feetOffsetY;
      var left = m.x - spec.feetOffsetX;
      if (wx >= left && wx <= left + w && wy >= top && wy <= top + h) {
        return m;
      }
    }
    return null;
  }

  function triggerPathTo(worldX, worldY, interaction) {
    if (!pathfinder || !mapData || !player) return;
    // Đợt P2A: bấm đi đâu đó = tự đứng dậy khỏi thiền rồi mới đi.
    if (meditation) stopMeditation('move');

    clickRipple = {
      x: worldX,
      y: worldY,
      radius: 4,
      maxRadius: 22,
      alpha: 0.95
    };

    var grid = mapData.collisionGrid;
    var gs = mapData.gridSize || 24;
    var rows = grid ? grid.length : 0;
    var cols = (rows > 0 && grid[0]) ? grid[0].length : 0;

    var path = pathfinder.findPath(
      player.x,
      player.y,
      worldX,
      worldY,
      grid,
      gs
    );

    // Nếu không tìm được đường, dùng findNearestWalkable hoặc quét bán kính tăng dần quanh đích (Đợt 6 - Việc 3)
    if ((!path || path.length === 0) && grid && rows > 0 && cols > 0) {
      var tgx = Math.max(0, Math.min(cols - 1, Math.floor(worldX / gs)));
      var tgy = Math.max(0, Math.min(rows - 1, Math.floor(worldY / gs)));

      var near = pathfinder.findNearestWalkable ? pathfinder.findNearestWalkable(tgx, tgy, grid) : null;
      if (near) {
        var altX = (near.gx + 0.5) * gs;
        var altY = (near.gy + 0.5) * gs;
        path = pathfinder.findPath(player.x, player.y, altX, altY, grid, gs);
      }

      // Quét bán kính tăng dần tìm ô đi được mà findPath tới được
      if (!path || path.length === 0) {
        var maxR = 25;
        for (var r = 1; r <= maxR && (!path || path.length === 0); r++) {
          for (var dx = -r; dx <= r && (!path || path.length === 0); dx++) {
            for (var dy = -r; dy <= r; dy++) {
              if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
              var nx = tgx + dx;
              var ny = tgy + dy;
              if (ny >= 0 && ny < rows && nx >= 0 && nx < cols && grid[ny][nx] === 0) {
                var candX = (nx + 0.5) * gs;
                var candY = (ny + 0.5) * gs;
                var testPath = pathfinder.findPath(player.x, player.y, candX, candY, grid, gs);
                if (testPath && testPath.length > 0) {
                  path = testPath;
                  break;
                }
              }
            }
          }
        }
      }
    }

    if (path && path.length > 0) {
      if (path.length > 1 && Math.hypot(path[0].x - player.x, path[0].y - player.y) < 6) {
        path.shift();
      }
      currentPath = path;
      if (player) player.path = currentPath;
      pendingInteraction = interaction;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('player_first_move'));
      }
      return path;
    } else {
      currentPath = [];
      if (player) player.path = currentPath;
      pendingInteraction = null;
      return [];
    }
  }

  function triggerDialogueLinhNhi() {
    triggerDialogue(mapData.linhnhi);
  }

  function triggerLockedDoorToast() {
    if (audioAPI) audioAPI.playDoorKnock();
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast(mapData.temple.lockedToast);
    }
  }

  /**
   * Chuyển đổi giữa 2 bản đồ với hiệu ứng mờ dần (Fade)
   */
  function switchMap(targetMapId, targetSpawn) {
    // Đợt M2: chặn vào Rừng Độc trước cổng (§6.4) + khóa cổng map giữa trận
    // theo kịch bản/đêm oán linh (§4, §6.1). Thông báo hạn chế 1 lần/2 giây
    // để đứng trong vùng cổng không spam toast mỗi khung hình.
    if (player) {
      var mdSw = getMoDauAPI();
      if (mdSw) {
        var stSw = mdSw.ensureState(player);
        var nowSw = (typeof performance !== 'undefined') ? performance.now() : 0;
        if (targetMapId === 'rung-doc' && !stSw.gatePassed) {
          if (nowSw - modauExitToastAt > 2000) {
            modauExitToastAt = nowSw;
            modauToast('Phải qua đêm oán linh mới vào được Rừng Độc');
          }
          return;
        }
        if ((stSw.battle.id || stSw.siege.active) && targetMapId !== currentMapId) {
          if (nowSw - modauExitToastAt > 2000) {
            modauExitToastAt = nowSw;
            modauToast('Đang giao chiến — không thể rời khỏi đây!');
          }
          return;
        }
      }
    }
    // Đợt P2A: đổi map = rời nơi đang thiền -> đứng dậy, không mang trạng thái thiền sang map mới.
    if (meditation) stopMeditation('map');
    if (mapFade.alpha > 0 || mapFade.dir !== 0) {
      // Đang fade chuyển cảnh: xếp hàng (yêu cầu cuối thắng), chạy ngay khi fade xong
      pendingMapSwitch = { id: targetMapId, spawn: targetSpawn };
      return;
    }
    mapFade.dir = 1;
    mapFade.callback = function () {
      // Nếu rời Rừng Độc về Miếu Hoang -> hiển thị tổng kết buổi farm (Brief §6 & Hồ sơ 41 §8)
      if (currentMapId === 'rung-doc' && targetMapId === 'mieu_hoang') {
        if (player.farmSession && (player.farmSession.kills > 0 || player.farmSession.linhThach > 0 || player.farmSession.tuViMoc > 0)) {
          if (typeof window !== 'undefined' && window.GameUI) {
            window.GameUI.showSessionSummary(player.farmSession);
          }
        }
        player.farmSession = null;
        if (stateAPI) stateAPI.breakHuntChain(player);
      } else if (targetMapId === 'rung-doc') {
        // Bắt đầu farm session mới
        player.farmSession = {
          startTime: Date.now(),
          kills: 0,
          tuViMoc: 0,
          linhThach: 0,
          notableLoot: []
        };
      }

      currentMapId = targetMapId;
      zoneClock = 0; // Đợt V1 chặng 0: đổi map -> đồng hồ nhịp vùng chạy lại từ đầu
      // Đợt 3 (Note 3B): chuyển theme nhạc + môi trường theo map, crossfade trong GameMusic
      if (typeof window !== 'undefined' && window.GameMusic) {
        window.GameMusic.setMap(targetMapId);
      }
      // Đợt LINHME-MAP: Bật/tắt thanh kỹ năng ruộng theo map hiện tại
      // PLOTFIELD: truyền rõ chế độ 'farm' để thanh không kẹt ở chế độ
      // 'linhdien' sau khi rời Miếu Hoang; đặt lại trạng thái kiểm tra gần ruộng.
      linhDienBarState = null;
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.updateFarmSkillBar) {
        window.GameUI.updateFarmSkillBar(targetMapId === 'ruong-linh-me', 'farm');
      }
      // Đợt DANSKILL-MAP: Bật/tắt thanh kỹ năng luyện đan theo map hiện tại
      // (chỉ hiện ở map Đan Phòng; hai thanh không bao giờ hiện cùng lúc
      // nên dùng chung vị trí neo với thanh pháp quyết ruộng là hợp lý).
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.updateDanskillBar) {
        window.GameUI.updateDanskillBar(targetMapId === 'phong-luyen-dan');
      }
      var mapHolder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (mapData && mapData.maps ? mapData : null);
      if (mapHolder && mapHolder.getMap) {
        mapData = mapHolder.getMap(targetMapId);
      }

      spawnFieldMonstersForMap(mapData);

      player.x = targetSpawn.x;
      player.y = targetSpawn.y;
      // Khóa cổng thoát sau khi tới nơi (xem portalsArmed ở trên): chỉ mở lại khi
      // đã qua thời gian ân hạn và người chơi ra khỏi mọi vùng cổng.
      portalsArmed = false;
      portalRearmAt = performance.now() + 1600;
      // Yêu cầu chuyển map xếp hàng trùng hệt chuyến vừa hoàn thành (do đứng trong
      // vùng cổng suốt lúc fade-out gọi lại switchMap mỗi khung hình) là dư thừa:
      // hủy để khỏi fade hai lần vô ích. Yêu cầu khác map/điểm đến vẫn giữ nguyên.
      if (pendingMapSwitch && pendingMapSwitch.id === targetMapId && pendingMapSwitch.spawn &&
          pendingMapSwitch.spawn.x === targetSpawn.x && pendingMapSwitch.spawn.y === targetSpawn.y) {
        pendingMapSwitch = null;
      }
      currentPath = [];
      targetMonster = null;
      castState = null; // đổi map = ngắt chiêu đang vận
      skillCastAnim = null; // Đợt K2: khung tung chiêu + chuỗi Liên Hoàn cũng gãy khi đổi map
      basicSwing = null; // Đợt SWINGFIX: đổi map = nhịp vung gãy theo cùng luật
      combatAnim = null; swordDrawn = false; // Đợt COMBAT-RIG: đổi map = gãy dải combat, kiếm về bao
      lienHoanState = { elem: null, stacks: 0 };
      groundDrops = [];
      visualEffects = [];
      projectiles = [];
      currentZoneId = null;

      updateCamera();
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.refreshHUD();
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('map_switched'));
      }
    };
  }

  function teleportTo(mapId, x, y) {
    var gateHolder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (mapData && mapData.maps ? mapData : null);
    var gateMap = (gateHolder && gateHolder.getMap) ? gateHolder.getMap(mapId) : null;
    if (gateMap && gateMap.minRealmRank) {
      var gateState = (typeof window !== 'undefined' && window.GameState) ? window.GameState : stateAPI;
      var myRank = (gateState && gateState.getRealmRank && player) ? gateState.getRealmRank(player) : 99;
      if (myRank < gateMap.minRealmRank) {
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Cảnh giới chưa đủ — ' + gateMap.name + ' cần ' + (gateMap.minRealmLabel || '') + '. Hãy tu luyện cân bằng cả năm đường.');
        }
        return;
      }
    }
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.closeTeleportModal) {
      window.GameUI.closeTeleportModal();
    }
    var mapHolder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (mapData && mapData.maps ? mapData : null);
    var targetMap = (mapHolder && mapHolder.getMap) ? mapHolder.getMap(mapId) : mapData;
    var spawn = (x !== undefined && y !== undefined) ? { x: x, y: y } : (targetMap ? targetMap.spawn : { x: 560, y: 620 });
    switchMap(mapId, spawn);
  }

  // ============================================================
  // DI CHUYỂN BẰNG BẢN ĐỒ TỔNG QUAN & DÙNG VẬT PHẨM (Đợt 6 - Việc 1 & 4)
  // ============================================================
  var travelState = {
    active: false,
    targetMapId: null,
    routePlan: null,
    combatStamp: 0,
    lastLegAt: 0
  };

  function planTravelRoute(fromMapId, toMapId) {
    if (!fromMapId || !toMapId) return null;
    if (fromMapId === toMapId) return { route: [fromMapId], needsTeleport: false, finalMapId: toMapId };

    var directRoute = findRoute(fromMapId, toMapId);
    if (directRoute) {
      return { route: directRoute, needsTeleport: false, finalMapId: toMapId };
    }

    if (TELEPORT_ONLY_MAPS.indexOf(toMapId) !== -1) {
      var routeToAltar = findRoute(fromMapId, 'dai-truyen-tong');
      if (routeToAltar) {
        return { route: routeToAltar.concat([toMapId]), needsTeleport: true, finalMapId: toMapId };
      }
    }
    return null;
  }

  function travelToMap(mapId) {
    if (!mapId || !player) return { ok: false, reason: 'invalid_param' };

    var weakestTuVi = getWeakestTuVi(player);

    // 1. Cùng map
    if (mapId === currentMapId) {
      return { ok: true, sameMap: true };
    }

    // 2. Khóa cảnh giới
    var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (mapData && mapData.maps ? mapData : (typeof require !== 'undefined' ? require('./mapdata.js') : null));
    var gateMap = (holder && holder.getMap) ? holder.getMap(mapId) : null;
    if (gateMap && gateMap.minRealmRank) {
      var gateState = (typeof window !== 'undefined' && window.GameState) ? window.GameState : stateAPI;
      var myRank = (gateState && gateState.getRealmRank && player) ? gateState.getRealmRank(player) : 0;
      if (myRank < gateMap.minRealmRank) {
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Cảnh giới chưa đủ — ' + gateMap.name + ' cần ' + (gateMap.minRealmLabel || '') + '. Hãy tu luyện cân bằng cả năm đường.');
        }
        return { ok: false, reason: 'realm_rank_low', minRank: gateMap.minRealmRank, reqTuVi: gateMap.minRealmRank * 100, curTuVi: weakestTuVi };
      }
    }

    // Đợt E1 Lớp 3: cảnh báo sàn trang bị khi vào nội dung mốc (không khóa).
    try {
      var tbAPI3 = (typeof window !== 'undefined' && window.GameTrangBi) ? window.GameTrangBi : (typeof global !== 'undefined' && global.GameTrangBi ? global.GameTrangBi : (typeof require !== 'undefined' ? require('./trangbi.js') : null));
      if (tbAPI3 && tbAPI3.checkGearFloor && gateMap && gateMap.minRealmRank) {
        var minTier = (gateMap.minRealmRank >= 10) ? 2 : 1;
        var gf = tbAPI3.checkGearFloor(player, minTier);
        if (gf && gf.below && typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Cảnh báo: lực trang bị dưới sàn mốc — gợi ý lãnh bộ cấp phát.');
        }
      }
    } catch (e) {}

    // 3. Lập tuyến di chuyển
    var plan = planTravelRoute(currentMapId, mapId);
    if (!plan || !plan.route || plan.route.length === 0) {
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Không tìm được đường tới ' + (gateMap ? gateMap.name : mapId));
      }
      return { ok: false, reason: 'no_route' };
    }

    cancelAutoPath(true);
    travelState = {
      active: true,
      targetMapId: mapId,
      routePlan: plan,
      combatStamp: lastCombatTime,
      lastLegAt: 0
    };

    return { ok: true, route: plan.route, needsTeleport: plan.needsTeleport };
  }

  function cancelTravel() {
    travelState.active = false;
    travelState.targetMapId = null;
    travelState.routePlan = null;
    currentPath = [];
    pendingInteraction = null;
    return { ok: true };
  }

  function updateTravel() {
    if (!travelState.active || !player || !mapData) return;
    if (mapFade.alpha > 0) return;

    if (currentMapId === travelState.targetMapId) {
      cancelTravel();
      return;
    }

    if (lastCombatTime > travelState.combatStamp) {
      cancelTravel();
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Vào chiến đấu — đã dừng di chuyển.');
      }
      return;
    }

    var now = performance.now();

    if (travelState.routePlan && travelState.routePlan.needsTeleport && currentMapId === 'dai-truyen-tong') {
      var altarDist = Math.hypot(player.x - 480, player.y - 320);
      if (altarDist <= 64) {
        teleportTo(travelState.targetMapId);
        cancelTravel();
        return;
      }
      if (currentPath.length === 0 && now - travelState.lastLegAt > 500) {
        travelState.lastLegAt = now;
        triggerPathTo(480, 320, null);
      }
      return;
    }

    var nextTargetMap = (travelState.routePlan && travelState.routePlan.needsTeleport) ? 'dai-truyen-tong' : travelState.targetMapId;
    if (currentPath.length === 0 && now - travelState.lastLegAt > 500) {
      var exitHop = findNextHopExit(currentMapId, nextTargetMap);
      if (!exitHop) {
        cancelTravel();
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Không tìm được đường sang chặng tiếp theo.');
        }
        return;
      }
      travelState.lastLegAt = now;
      triggerPathTo(exitHop.target.x, exitHop.target.y, null);
    }
  }

  function useItem(itemId) {
    if (!player) return { ok: false, msg: 'Chưa khởi tạo nhân vật' };
    if (!stateAPI.hasItemInBag(player, itemId, 1)) {
      var msgNoItem = 'Không có vật phẩm trong túi đồ.';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgNoItem);
      }
      return { ok: false, msg: msgNoItem };
    }

    // Đợt M2: vật phẩm phàm tục dùng cho mình hoặc cho Linh Nhi (hỏi qua
    // modal chọn); Bẫy Săn đặt ngay tại chỗ đứng.
    if (itemId === 'banh-bao' || itemId === 'thuoc-cam' || itemId === 'cui-suoi') {
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openModauUseChoice) {
        window.GameUI.openModauUseChoice(itemId);
        return { ok: true, msg: 'Chọn người dùng vật phẩm.' };
      }
      return applyModauUse(itemId, 'self');
    }
    if (itemId === 'bay-san') {
      return modauPlaceTrap();
    }

    // Đợt N2: dùng trứng trong túi = bắt đầu ấp (thẻ chi tiết túi có nút
    // Dùng; bảng thú cũng có nút Ấp riêng). Trứng rời túi vào danh sách ấp.
    var n2UseApi = (typeof window !== 'undefined') ? window.GameLinhThu : null;
    if (n2UseApi && n2UseApi.EGG_MAP && n2UseApi.EGG_MAP[itemId]) {
      var n2EggState = n2UseApi.ensureState(player);
      var n2Egg = n2UseApi.startIncubation(n2EggState, itemId, Date.now());
      if (!n2Egg.ok) {
        if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast(n2Egg.reason);
        return { ok: false, msg: n2Egg.reason };
      }
      stateAPI.removeItemFromBag(player, itemId, 1);
      stateAPI.savePlayer(player);
      var n2EggDef = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS[itemId] : null;
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Đã bắt đầu ấp ' + (n2EggDef ? n2EggDef.name : itemId) + ' — xem tiến độ trong Bảng Linh Thú.');
        if (window.GameUI.openLinhThu) window.GameUI.openLinhThu();
      }
      return { ok: true, msg: 'Đang ấp trứng.' };
    }

    var pillElemMap = {
      'dan-kim': 'kim',
      'dan-moc': 'moc',
      'dan-thuy': 'thuy',
      'dan-hoa': 'hoa',
      'dan-tho': 'tho'
    };
    var elem = pillElemMap[itemId];
    if (elem) {
      if (!player.paths[elem]) player.paths[elem] = { tuVi: 0 };
      // Đợt T1: đan cũng không đẩy tu vi vượt TRẦN MỐC chưa đột phá. Đường
      // đã đầy trần: KHÔNG trừ đan, báo rõ lý do. Còn thiếu một ít thì đan
      // chỉ hấp thụ tới trần và vẫn bị tiêu hao (báo trước trong thông báo).
      var elemNames = { kim: 'Kim', moc: 'Mộc', thuy: 'Thủy', hoa: 'Hỏa', tho: 'Thổ' };
      var capNow = (stateAPI && stateAPI.getMocCap) ? stateAPI.getMocCap(player) : Infinity;
      var roomNow = capNow - (player.paths[elem].tuVi || 0);
      if (roomNow <= 0) {
        var msgCap = 'Đường ' + (elemNames[elem] || elem) + ' đã đầy trần mốc hiện tại (' + capNow + ' tu vi) — hãy Đột Phá Tiểu Mốc (gặp Chấp Sự) để mở trần trước khi dùng đan.';
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast(msgCap);
        }
        return { ok: false, reason: 'path_capped', msg: msgCap };
      }
      stateAPI.removeItemFromBag(player, itemId, 1);
      var addedPill = Math.min(20, roomNow);
      player.paths[elem].tuVi = (player.paths[elem].tuVi || 0) + addedPill;

      var stats = stateAPI.deriveStats(player.paths, player.equipment, undefined, player);
      player.hpMax = stats.hpMax;
      player.linhLucMax = stats.linhLucMax;
      stateAPI.savePlayer(player);

      var msg = 'Đã dùng ' + (elemNames[elem] || elem) + ' Linh Đan, +' + addedPill + ' tu vi ' + (elemNames[elem] || elem) + '!' +
        (addedPill < 20 ? ' (Đan chỉ hấp thụ tới trần mốc ' + capNow + '.)' : '');
      if (audioAPI) audioAPI.playChime();
      spawnFloatingText('+' + addedPill + ' Tu vi ' + (elemNames[elem] || elem), player.x, player.y - 35, '#ffe9a8');
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msg);
        window.GameUI.refreshHUD();
      }
      return { ok: true, msg: msg, tuVi: player.paths[elem].tuVi, added: addedPill };
    }

    // Đợt T1: đan PHỤ TRỢ TẦNG (hồ sơ 06) không uống trực tiếp — chúng là
    // điều kiện tiêu hao tại thời điểm đột phá tiểu mốc (Tụ Khí Tán ở mốc
    // 4->5, Ngưng Khí Đan ở mốc 7->8). Bấm dùng: chỉ đường, không tiêu hao.
    if (itemId === 'tu-khi-tan' || itemId === 'ngung-khi-dan') {
      var auxName = itemId === 'tu-khi-tan' ? 'Tụ Khí Tán' : 'Ngưng Khí Đan';
      var msgAux = auxName + ' là đan phụ trợ đột phá tiểu mốc — không uống trực tiếp. Hãy mở bảng Đột Phá Tiểu Mốc (gặp Chấp Sự Đường hoặc nút trong Bảng Nhân Vật), đan sẽ được tiêu hao đúng lúc đột phá.';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgAux);
      }
      return { ok: false, reason: 'aux_breakthrough_pill', msg: msgAux };
    }

    if (itemId === 'truc-co-dan') {
      return tryBreakthrough();
    }

    // Đợt T3: Ngũ Hành Quy Nguyên Đan không uống trực tiếp — nó là đan của
    // mốc đột phá ĐẠI cảnh giới Kim Đan (phải qua tâm ma + độ kiếp trong
    // Bảng Đột Phá Kim Đan). Bấm dùng: mở bảng, không tiêu hao.
    if (itemId === 'ngu-hanh-quy-nguyen-dan') {
      var msgKD = 'Ngũ Hành Quy Nguyên Đan là đan kết đan — hãy mở Bảng Đột Phá Kim Đan (nút trong Bảng Nhân Vật): thắng tâm ma rồi chịu độ kiếp 5 tia mới kết đan được. Đan chỉ tiêu hao khi kết đan thành công.';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgKD);
      }
      if (typeof window !== 'undefined' && window.GameKimDan && window.GameKimDan.openPanel) {
        window.GameKimDan.openPanel();
      }
      return { ok: false, reason: 'grand_breakthrough_pill', msg: msgKD };
    }

    // Đợt V1 chặng 1: Hoa Giải Độc — giải độc tức thì + kháng độc một lúc
    // (xem applyAntidoteFlower trong khối V1 chặng 1 ở đầu tệp).
    if (itemId === 'hoa-giai-doc') {
      stateAPI.removeItemFromBag(player, itemId, 1);
      var cured = applyAntidoteFlower(player);
      stateAPI.savePlayer(player);
      var msgFlower = 'Đã dùng Hoa Giải Độc: hết độc, kháng độc ' + POISON_RESIST_DURATION + ' giây!';
      if (audioAPI && audioAPI.playChime) audioAPI.playChime();
      spawnFloatingText('Giải độc!', player.x, player.y - 35, '#b6ff7a');
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgFlower);
        window.GameUI.refreshHUD();
      }
      return { ok: true, msg: msgFlower, resistUntil: cured.resistUntil };
    }

    // Đợt LINHME: dùng món ăn hồi phục theo giờ (Cơm Linh Mễ, Cơm Hấp Băng Tinh, Cháo Linh Mễ)
    var foodBuffApi = (typeof window !== 'undefined') ? window.GameFoodBuff : null;
    if (!foodBuffApi && typeof require === 'function') {
      try { foodBuffApi = require('./food-buff.js'); } catch (e) { foodBuffApi = null; }
    }
    if (foodBuffApi && foodBuffApi.FOOD_DEFS && foodBuffApi.FOOD_DEFS[itemId]) {
      var eatRes = foodBuffApi.eatFood(player, itemId, Date.now());
      if (!eatRes.ok) {
        if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast(eatRes.msg);
        return { ok: false, msg: eatRes.msg };
      }
      // P2B (47§3): món ăn hồi máu hiện có là đường xóa trọng thương NGAY
      // (không bịa thuốc mới; FOOD_DEFS là đường hồi máu thật trong mã).
      var p2bFoodApi = getP2BApi();
      var p2bWoundGone = p2bFoodApi ? p2bFoodApi.clearWound(player) : false;
      var eatMsg = eatRes.msg + (p2bWoundGone ? ' Trọng thương đã tan.' : '');
      if (p2bWoundGone && stateAPI) stateAPI.savePlayer(player);
      if (audioAPI && audioAPI.playChime) audioAPI.playChime();
      spawnFloatingText(p2bWoundGone ? 'Trọng thương tan!' : 'Linh Thực Hồi Phục!', player.x, player.y - 35, '#ffd700');
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(eatMsg);
        window.GameUI.refreshHUD();
      }
      return { ok: true, msg: eatMsg, buff: eatRes.buff, woundCleared: p2bWoundGone };
    }

    return { ok: false, msg: 'Vật phẩm không thể sử dụng trực tiếp' };
  }

  // Đợt M2: module mở đầu (js/mo-dau.js) giữ luật + dữ liệu phần mở đầu.
  // Engine lấy qua một cửa duy nhất — trình duyệt đọc window, Node đọc
  // global/require như các module khác.
  function getMoDauAPI() {
    if (typeof window !== 'undefined' && window.GameMoDau) return window.GameMoDau;
    if (typeof global !== 'undefined' && global.GameMoDau) return global.GameMoDau;
    if (typeof require !== 'undefined') {
      try { return require('./mo-dau.js'); } catch (e) { return null; }
    }
    return null;
  }

  // Đợt T2: module Đột Phá Đại Cảnh Giới (js/dotpha.js) giữ CẤU HÌNH (tỉ lệ
  // khóa 1.0 theo phán của Bui) + logic thuần của bảng đột phá và dẫn
  // đường. Engine lấy qua một cửa duy nhất — trình duyệt đọc window, Node
  // đọc global/require như các module khác.
  function getDotPhaAPI() {
    if (typeof window !== 'undefined' && window.GameDotPha) return window.GameDotPha;
    if (typeof global !== 'undefined' && global.GameDotPha) return global.GameDotPha;
    if (typeof require !== 'undefined') {
      try { return require('./dotpha.js'); } catch (e) { return null; }
    }
    return null;
  }

  // =========================================================================
  // ĐỢT P2B — HỒN / TRỌNG THƯƠNG / ĐIỂM TỬ / BÙA HỘ MỆNH / LOG CHẾT
  // (hồ sơ 47 §3/§4/§7, 48 §2/§7/§8 — phần chơi đơn)
  // Toàn bộ SỐ nằm trong js/p2b.js (P2B_CONST); engine chỉ móc luồng chơi thật.
  // =========================================================================
  var p2bLastSoulSec = 0;
  var p2bReviveFx = null;      // { start, dur, color } — ánh sáng hồi sinh 48§7
  var p2bDeathVignette = 0;    // 0..1 — xám mép màn hình khi gục
  var p2bDeathHandled = false; // đã ghi log + mở hồn cho cái chết hiện tại chưa

  function getP2BApi() {
    if (typeof window !== 'undefined' && window.GameP2B) return window.GameP2B;
    if (typeof global !== 'undefined' && global.GameP2B) return global.GameP2B;
    if (typeof require !== 'undefined') {
      try { return require('./p2b.js'); } catch (e) { return null; }
    }
    return null;
  }

  /** Đang vô địch sau khi bùa vỡ: chặn MỌI nguồn sát thương (quái/hazard/boss). */
  function p2bBlocksDamage() {
    var api = getP2BApi();
    return !!(api && player && api.isInvulnerable(player, Date.now()));
  }

  function p2bStrongestColor() {
    var api = getP2BApi();
    var elem = api ? api.strongestElement(player) : 'moc';
    return MEDITATE_ELEM_COLORS[elem] || '#55d882';
  }

  /** Tick mỗi khung (gameLoop, chạy cả khi hp = 0 nên hồn vẫn đếm giờ). */
  function p2bTick() {
    var api = getP2BApi();
    if (!api || !player) return;
    var nowMs = Date.now();
    var res = api.tick(player, nowMs);

    if (res.soulRemainingSec > 0 && res.soulRemainingSec !== p2bLastSoulSec) {
      p2bLastSoulSec = res.soulRemainingSec;
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.setDeathSoulStatus) {
        window.GameUI.setDeathSoulStatus(res.soulRemainingSec);
      }
    }
    if (res.soulEnded) {
      p2bLastSoulSec = 0;
      if (typeof window !== 'undefined' && window.GameUI) {
        if (window.GameUI.setDeathSoulStatus) window.GameUI.setDeathSoulStatus(0);
        // Hết giờ hồn -> modal chết như hiện tại (không kẹt).
        if (window.GameUI.showDeathModal) window.GameUI.showDeathModal(player.revivalPool);
      }
    }
    if (res.woundCleared) {
      if (stateAPI) stateAPI.savePlayer(player);
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Trọng thương đã tan theo thời gian.');
        window.GameUI.refreshHUD();
      }
    }

    // Điểm tử tự xóa khi đã rời xa rồi quay lại đúng bán kính (47§4).
    if (api.tickDeathPoint(player, currentMapId)) {
      if (stateAPI) stateAPI.savePlayer(player);
      spawnFloatingText('Điểm tử tan biến', player.x, player.y - 55, '#8fd8ff');
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Đã tới điểm tử — dấu chấm trên bản đồ tan biến.');
      }
    }
  }

  /** Sau hồi sinh thành công: gỡ hồn, cộng trọng thương, ghi log, diễn ánh sáng. */
  function p2bOnRevived(type) {
    var api = getP2BApi();
    if (!api || !player) return;
    api.endSoul();
    var nowMs = Date.now();
    var wound = api.applyWoundAfterRevive(player, nowMs);
    api.noteRevive(player, type, nowMs);
    p2bLastSoulSec = 0;
    p2bReviveFx = { start: performance.now(), dur: 1100, color: p2bStrongestColor() };
    if (stateAPI) stateAPI.savePlayer(player);
    spawnFloatingText('Hoàn hồn!', player.x, player.y - 60, p2bReviveFx.color);

    if (typeof window !== 'undefined' && window.GameUI) {
      if (window.GameUI.setDeathSoulStatus) window.GameUI.setDeathSoulStatus(0);
      var pct = Math.round(wound.penalty * 100);
      var mins = Math.round(api.P2B_CONST.WOUND_DECAY_MS / 60000);
      window.GameUI.showToast('Hồi sinh — trọng thương ' + wound.stacks + ' tầng: -' + pct +
        '% công/thủ/bạo kích/hồi phục trong ' + mins + ' phút (ăn món hồi máu để tan ngay).');
      window.GameUI.refreshHUD();
    }
  }

  // =========================================================================
  // ĐỘ KIẾP TRÚC CƠ — CẢNH DIỄN THẬT 3 TIA (Đợt T2)
  // Chuẩn diễn theo tài liệu độ kiếp Vô Sắc (docs/realm-prep mục 10): mây
  // kiếp xoáy tối kéo tới (lớp phủ cục bộ quanh nhân vật, KHÔNG dùng lớp
  // tối ngày đêm), từng tia sét vẽ bằng đường gấp khúc sáng từ mây xuống
  // nhân vật + chớp sáng + rung màn hình tăng dần + hạt điện tóe; kết thúc
  // mây tan THEO VÒNG TRÒN từ nhân vật kèm cột sáng. Theo phán của Bui
  // 14:12 ngày 2026-11-10 ("Giữ 100% như hiện tại, chỉ thêm độ kiếp diễn
  // thật"), đột phá đủ điều kiện là CHẮC CHẮN thành công — cảnh chỉ có một
  // kết cục thành công, không tồn tại nhánh thất bại. Cảnh chỉ là lớp DIỄN
  // — kết quả đột phá đã áp đồng bộ trong tryBreakthrough (luật nhãn
  // REALMFIX: nhãn chỉ đổi khi đột phá thành công, áp ngay tại thời điểm bấm).
  // =========================================================================
  var tribulation = null;

  // boltCount: số tia của thang độ kiếp (hồ sơ 05D §3 — Trúc Cơ 3, Kim Đan
  // 5, Nguyên Anh 7, Hóa Thần 9). Không truyền -> 3 (độ kiếp Trúc Cơ của T2
  // giữ nguyên hành vi). Đợt T3 dùng startTribulation(5) cho Kim Đan.
  function startTribulation(boltCount) {
    if (!player) return;
    tribulation = {
      t: 0,
      phase: 'gather',
      gatherDur: 1.4,
      boltInterval: 0.85,
      boltsTotal: (typeof boltCount === 'number' && boltCount > 0) ? Math.floor(boltCount) : 3,
      boltsHit: 0,
      nextBoltAt: 1.4,
      outcome: 'success',
      outcomeDur: 1.7,
      outcomeT: 0,
      bolt: null, // { topX, topY, botX, botY, age, seed, power, variant, flip }
      flash: 0,
      sparks: [],
      // Đợt KIẾP VÂN vòng 3 — trạng thái THUẦN HÌNH ẢNH (không đụng kịch
      // bản pha/con số): hạt sáng bay lên + mưa tia lửa vàng ở pha kết,
      // cung điện bò trong mây ở pha tụ/đánh, vụ nổ của tia cuối.
      motes: [],
      rain: [],
      arcs: [],
      arcTimer: 0.3,
      burst: null, // { t, x, y }
      burstSparks: [],
      seed: Math.random() * 1000
    };
    // Âm thanh vòng 3: sấm rền lớn dần suốt pha tụ thay tiếng sấm xa một
    // lần của T2 (playThunderFar giữ làm đường lùi cho môi trường thiếu
    // hàm mới — stub kiểm tra cũ).
    if (audioAPI && audioAPI.startTribRumble) audioAPI.startTribRumble();
    else if (audioAPI && audioAPI.playThunderFar) audioAPI.playThunderFar();
  }

  function tribulationStrike() {
    if (!tribulation || !player) return;
    var topX = player.x + (Math.random() - 0.5) * 50;
    var topY = player.y - 380;
    var botX = player.x;
    var botY = player.y - 14;
    tribulation.boltsHit++;
    // Đợt KIẾP VÂN vòng 3: tia là HÌNH SINH THẬT (không vẽ polyline nữa —
    // đường thủ tục đã hỏng hai vòng). Biến thể đi theo thang nặng dần:
    // tia i dùng ảnh round(i/(total-1)*3) trong bộ 4 (nhẹ → nặng nhất);
    // lật ngang ngẫu nhiên để các tia không lặp hình. power giữ thang
    // 1..total như vòng 2 (tia sau mạnh hơn tia trước).
    var total = tribulation.boltsTotal;
    var idx = total > 1 ? Math.round((tribulation.boltsHit - 1) / (total - 1) * 3) : 3;
    tribulation.bolt = {
      topX: topX, topY: topY, botX: botX, botY: botY,
      age: 0,
      seed: Math.random() * 100,
      power: tribulation.boltsHit,
      variant: idx,
      flip: Math.random() < 0.5
    };
    tribulation.flash = 1;
    // Rung màn hình tăng dần theo tia (thang neo của chuẩn độ kiếp: tia
    // cuối rung mạnh nhất).
    triggerScreenShake(0.28 + tribulation.boltsHit * 0.08, 5 + tribulation.boltsHit * 3);
    // Tiếng sét tỉ lệ sức tia: p01 đi 0 → 1 theo thứ tự tia (cả thang 3
    // lẫn thang 5), tia cuối to và trầm nhất + dư âm rền sau đòn.
    if (audioAPI && audioAPI.playBolt) {
      audioAPI.playBolt(total > 1 ? (tribulation.boltsHit - 1) / (total - 1) : 1);
    }
    for (var s = 0; s < 14; s++) {
      var ang = Math.random() * Math.PI * 2;
      var spd = 40 + Math.random() * 130;
      tribulation.sparks.push({
        x: botX, y: botY,
        vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 40,
        t: 0, dur: 0.4 + Math.random() * 0.3
      });
    }
    // Tia CUỐI là một vụ nổ (theo video mẫu của Bui): khung bùng nổ tỏa
    // tròn trắng–tím tại điểm chạm + vệt tia lửa văng ra. Thuần hình ảnh:
    // burst sống 0,5s trong lớp vẽ, không đổi nhịp pha.
    if (tribulation.boltsHit >= total) {
      tribulation.burst = { t: 0, x: botX, y: botY };
      for (var bs = 0; bs < 26; bs++) {
        var ba = Math.random() * Math.PI * 2;
        var bsp = 120 + Math.random() * 320;
        tribulation.burstSparks.push({
          x: botX, y: botY - 6,
          vx: Math.cos(ba) * bsp, vy: Math.sin(ba) * bsp - 60,
          t: 0, dur: 0.45 + Math.random() * 0.4
        });
      }
    }
  }

  // Đợt KIẾP VÂN vòng 3: sinh một cung điện bò trong mây (pha tụ + pha
  // đánh). Cung sống ngắn 0,16–0,38s, nhấp nháy mạnh; vị trí neo TƯƠNG
  // ĐỐI theo nhân vật (dx quanh vòng mây, dy quanh bụng mây py−150) nên
  // bám mây khi vẽ. Cửa sổ nguồn ngẫu nhiên trên ảnh cung + lật ngang để
  // không lộ lặp; biến thể hồng đỏ hiếm (~16%).
  function spawnTribArc(tr, strength) {
    var imgs = [assets.cung_dien_1, assets.cung_dien_2, assets.cung_dien_3];
    var pick = Math.random();
    var vi = pick < 0.42 ? 0 : (pick < 0.84 ? 1 : 2);
    var img = imgs[vi];
    if (!img || !img.complete || !img.naturalWidth) return;
    var winFrac = 0.4 + Math.random() * 0.3;
    tr.arcs.push({
      img: img,
      vi: vi,
      dx: (Math.random() - 0.5) * 320,
      dy: -330 + (Math.random() - 0.5) * 76,
      w: (110 + Math.random() * 90) * (0.55 + 0.6 * strength) * 1.15,
      sx: Math.random() * (1 - winFrac),
      sw: winFrac,
      flip: Math.random() < 0.5,
      seed: Math.random() * 100,
      t: 0,
      dur: 0.22 + Math.random() * 0.28
    });
  }

  function updateTribulation(dt) {
    if (!tribulation) return;
    var tr = tribulation;
    tr.t += dt;
    if (tr.flash > 0) tr.flash = Math.max(0, tr.flash - dt * 5.5);
    if (tr.bolt) {
      tr.bolt.age += dt;
      if (tr.bolt.age > 0.22) tr.bolt = null;
    }
    for (var i = tr.sparks.length - 1; i >= 0; i--) {
      var sp = tr.sparks[i];
      sp.t += dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += 260 * dt;
      if (sp.t >= sp.dur) tr.sparks.splice(i, 1);
    }
    // Vòng 3: tuổi của vụ nổ tia cuối + vệt lửa văng (thuần hình ảnh).
    if (tr.burst) {
      tr.burst.t += dt;
      if (tr.burst.t > 0.5) tr.burst = null;
    }
    for (var bi2 = tr.burstSparks.length - 1; bi2 >= 0; bi2--) {
      var bsp2 = tr.burstSparks[bi2];
      bsp2.t += dt;
      bsp2.x += bsp2.vx * dt;
      bsp2.y += bsp2.vy * dt;
      bsp2.vy += 300 * dt;
      if (bsp2.t >= bsp2.dur) tr.burstSparks.splice(bi2, 1);
    }
    // Vòng 3: cung điện trong mây — sinh dày dần theo độ tụ, sống ở cả
    // pha tụ lẫn pha đánh (sét sống trong mây trước và giữa các tia
    // giáng, đúng ngôn ngữ video mẫu).
    if (tr.phase === 'gather' || tr.phase === 'bolts') {
      var strength = tr.phase === 'gather' ? Math.min(1, tr.t / tr.gatherDur) : 1;
      tr.arcTimer -= dt;
      var maxArcs = tr.phase === 'gather' ? 3 + Math.round(3 * strength) : 5;
      if (tr.arcTimer <= 0 && tr.arcs.length < maxArcs) {
        spawnTribArc(tr, strength);
        tr.arcTimer = (tr.phase === 'gather' ? 0.30 - 0.19 * strength : 0.15) * (0.7 + Math.random() * 0.6);
      }
      // Sấm rền bám độ tụ của mây.
      if (audioAPI && audioAPI.setTribRumbleLevel) audioAPI.setTribRumbleLevel(strength);
    }
    for (var ai = tr.arcs.length - 1; ai >= 0; ai--) {
      tr.arcs[ai].t += dt;
      if (tr.arcs[ai].t >= tr.arcs[ai].dur) tr.arcs.splice(ai, 1);
    }

    if (tr.phase === 'gather') {
      if (tr.t >= tr.gatherDur) {
        tr.phase = 'bolts';
      }
      return;
    }
    if (tr.phase === 'bolts') {
      if (tr.boltsHit < tr.boltsTotal && tr.t >= tr.nextBoltAt) {
        tribulationStrike();
        tr.nextBoltAt = tr.t + tr.boltInterval;
      }
      if (tr.boltsHit >= tr.boltsTotal && tr.t >= tr.nextBoltAt - tr.boltInterval + 0.55) {
        tr.phase = 'outcome';
        tr.outcomeT = 0;
        // Âm thanh pha kết: rền tắt, thiên âm sáng lên, gió nổi theo
        // độ bay của nhân vật.
        if (audioAPI && audioAPI.stopTribRumble) audioAPI.stopTribRumble();
        if (audioAPI && audioAPI.playHeavenChime) audioAPI.playHeavenChime();
        if (audioAPI && audioAPI.startTribWind) audioAPI.startTribWind();
      }
      return;
    }
    if (tr.phase === 'outcome') {
      tr.outcomeT += dt;
      // Gió bám độ cao bay lên (0 khi chạm đất, 1 ở đỉnh 84px).
      if (audioAPI && audioAPI.setTribWindLevel) {
        audioAPI.setTribWindLevel(Math.max(0, Math.min(1, computeTribulationLift() / TRIB_LIFT_H)));
      }
      // Đợt KIẾP VÂN vòng 2: hạt sáng sinh quanh chân nhân vật và bay lên
      // trong cột sáng suốt pha kết (tối đa ~26 hạt sống cùng lúc).
      if (player && tr.motes.length < 26 && Math.random() < 0.55) {
        tr.motes.push({
          x: player.x + (Math.random() - 0.5) * 96,
          y: player.y - Math.random() * 12,
          vy: -(26 + Math.random() * 38),
          sway: Math.random() * Math.PI * 2,
          t: 0, dur: 1.0 + Math.random() * 0.9,
          r: 1.1 + Math.random() * 1.9
        });
      }
      for (var mi = tr.motes.length - 1; mi >= 0; mi--) {
        var mo = tr.motes[mi];
        mo.t += dt;
        mo.y += mo.vy * dt;
        mo.x += Math.sin(mo.t * 3 + mo.sway) * 9 * dt;
        if (mo.t >= mo.dur) tr.motes.splice(mi, 1);
      }
      // Vòng 3: mưa tia lửa VÀNG rơi từ khe mây xé phía trên xuống quanh
      // nhân vật (ngôn ngữ pha kết của video mẫu), suốt pha kết.
      if (player && tr.rain.length < 48 && Math.random() < 0.9) {
        tr.rain.push({
          x: player.x + (Math.random() - 0.5) * 680,
          y: player.y - 430 + Math.random() * 120,
          vy: 130 + Math.random() * 90,
          sway: Math.random() * Math.PI * 2,
          len: 7 + Math.random() * 5,
          t: 0, dur: 2.6
        });
      }
      for (var rj = tr.rain.length - 1; rj >= 0; rj--) {
        var rd = tr.rain[rj];
        rd.t += dt;
        rd.y += rd.vy * dt;
        rd.x += Math.sin(rd.t * 2.2 + rd.sway) * 7 * dt;
        if (rd.t >= rd.dur || rd.y > player.y + 8) tr.rain.splice(rj, 1);
      }
      if (tr.outcomeT >= tr.outcomeDur) {
        if (audioAPI && audioAPI.stopTribWind) audioAPI.stopTribWind();
        if (audioAPI && audioAPI.stopTribRumble) audioAPI.stopTribRumble();
        tribulation = null;
      }
    }
  }

  function getTribulationState() {
    if (!tribulation) return null;
    return {
      active: true,
      phase: tribulation.phase,
      boltsHit: tribulation.boltsHit,
      boltsTotal: tribulation.boltsTotal,
      outcome: tribulation.outcome,
      liftY: Math.round(computeTribulationLift())
    };
  }

  // =========================================================================
  // Đợt KIẾP VÂN vòng 2 + vòng 3 (Bui chỉ rõ 17:32–17:33 ngày 2026-11-10,
  // video mẫu 04:30 ngày 2026-11-11): mây thật (vòng 1, giữ nguyên) + sét
  // SINH HÌNH THẬT trắng–tím + cung điện bò trong mây + tia cuối bùng nổ
  // + hào quang pha kết vàng (cột sáng mép mềm, vòng nhiều lớp, nắng vàng
  // xuyên mây, mưa tia lửa vàng) + NHÂN VẬT BAY LÊN khi thành công. Kịch
  // bản pha + mọi con số của T2/T3 giữ nguyên — đây thuần là lớp hình.
  // =========================================================================
  function tribSmooth(u) {
    u = Math.max(0, Math.min(1, u));
    return u * u * (3 - 2 * u);
  }

  // Độ nhấc nhân vật (px) theo tiến trình pha kết: bốc lên mềm trong
  // 38% đầu, lơ lửng ở đỉnh (nhấp nhô rất nhẹ) tới 68% — trùng cửa sổ hào
  // quang tỏa mạnh nhất — rồi hạ xuống mềm, về đúng 0 khi cảnh kết thúc.
  // Đỉnh đã chọn: 84px (đọc rõ ở kích thước thật, bóng đất tách hẳn).
  var TRIB_LIFT_H = 84;
  var playerLiftY = 0; // độ nhấc của KHUNG VẼ hiện tại — CHỈ là lệch vẽ, player.y không bao giờ đổi
  function computeTribulationLift() {
    if (!tribulation || tribulation.phase !== 'outcome') return 0;
    var op = tribulation.outcomeT / tribulation.outcomeDur;
    if (op < 0.38) return TRIB_LIFT_H * tribSmooth(op / 0.38);
    if (op < 0.68) return TRIB_LIFT_H * (1 + 0.03 * Math.sin(tribulation.outcomeT * 2.4));
    return TRIB_LIFT_H * (1 - tribSmooth((op - 0.68) / 0.32));
  }

  // Kết cấu sáng vẽ sẵn một lần (vẽ lại bằng drawImage mỗi khung, rẻ hơn
  // tạo gradient lớn lặp lại): quầng radial trắng ấm + cột sáng (hồ sơ
  // ngang mềm hai mép, phai dần lên đỉnh) nướng sẵn màu vàng ấm.
  var tribGlowTex = null;
  var tribBeamTex = null;
  function getTribTextures() {
    if (tribGlowTex && tribBeamTex) return;
    var c1 = document.createElement('canvas');
    c1.width = 256; c1.height = 256;
    var g1 = c1.getContext('2d');
    var rg = g1.createRadialGradient(128, 128, 0, 128, 128, 128);
    rg.addColorStop(0, 'rgba(255, 250, 224, 1)');
    rg.addColorStop(0.25, 'rgba(255, 244, 200, 0.55)');
    rg.addColorStop(0.6, 'rgba(255, 238, 180, 0.15)');
    rg.addColorStop(1, 'rgba(255, 238, 180, 0)');
    g1.fillStyle = rg;
    g1.fillRect(0, 0, 256, 256);
    tribGlowTex = c1;

    var c2 = document.createElement('canvas');
    c2.width = 256; c2.height = 256;
    var g2 = c2.getContext('2d');
    var hg = g2.createLinearGradient(0, 0, 256, 0);
    hg.addColorStop(0, 'rgba(255, 240, 196, 0)');
    hg.addColorStop(0.22, 'rgba(255, 242, 204, 0.30)');
    hg.addColorStop(0.5, 'rgba(255, 252, 232, 0.82)');
    hg.addColorStop(0.78, 'rgba(255, 242, 204, 0.30)');
    hg.addColorStop(1, 'rgba(255, 240, 196, 0)');
    g2.fillStyle = hg;
    g2.fillRect(0, 0, 256, 256);
    g2.globalCompositeOperation = 'destination-in';
    var vg = g2.createLinearGradient(0, 0, 0, 256);
    vg.addColorStop(0, 'rgba(255,255,255,0)');
    vg.addColorStop(0.4, 'rgba(255,255,255,0.5)');
    vg.addColorStop(0.75, 'rgba(255,255,255,0.88)');
    vg.addColorStop(1, 'rgba(255,255,255,1)');
    g2.fillStyle = vg;
    g2.fillRect(0, 0, 256, 256);
    tribBeamTex = c2;
  }

  // Quầng radial theo tông màu (tím cho lôi kiếp, hồng cho cung đỏ) —
  // dùng cho mây phát sáng từ bên trong quanh cung điện và miệng tia.
  var tribGlowTexByKey = {};
  function getTribGlowTex(key) {
    if (tribGlowTexByKey[key]) return tribGlowTexByKey[key];
    if (typeof document === 'undefined') return null;
    var rgb = key === 'pink' ? '255, 120, 160' : '168, 130, 255';
    var c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    var g = c.getContext('2d');
    var rg = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    rg.addColorStop(0, 'rgba(' + rgb + ', 0.9)');
    rg.addColorStop(0.3, 'rgba(' + rgb + ', 0.42)');
    rg.addColorStop(0.65, 'rgba(' + rgb + ', 0.12)');
    rg.addColorStop(1, 'rgba(' + rgb + ', 0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, 256, 256);
    tribGlowTexByKey[key] = c;
    return c;
  }

  // Cường độ tia theo tuổi: chớp mạnh nhất lúc chạm đất, suy giảm nhanh
  // kèm nhấp nháy tần số cao và một nhịp lóe lại (restrike) — tia sống
  // trong 0,22 giây chứ không phải một khung tĩnh mờ dần đều. (Vòng 2)
  function boltIntensity(bolt) {
    var u = bolt.age / 0.22;
    if (u >= 1) return 0;
    var decay = Math.pow(1 - u, 0.75);
    var flick = 0.84 + 0.16 * Math.sin(bolt.age * 170 + bolt.seed * 11);
    var restrike = 0.22 * Math.max(0, Math.sin(u * 9 + bolt.seed)) * (1 - u);
    return Math.max(0, Math.min(1.15, decay * flick + restrike));
  }

  // Vòng 3: vẽ tia lôi kiếp bằng ẢNH SINH THẬT — ảnh neo theo trục
  // mây→điểm chạm (xoay theo độ lệch ngang của miệng tia), bề rộng lớn
  // dần theo sức tia; kèm mây phát sáng từ bên trong quanh miệng tia và
  // vũng sáng tím tại điểm chạm đất (bloom như video mẫu).
  function drawLightningBolt(bolt, px, py) {
    var inten = boltIntensity(bolt);
    if (inten <= 0.01) return;
    var total = tribulation ? tribulation.boltsTotal : bolt.power;
    var p01 = total > 1 ? (bolt.power - 1) / (total - 1) : 1;
    var dx = bolt.botX - bolt.topX, dy = bolt.botY - bolt.topY;
    var len = Math.sqrt(dx * dx + dy * dy);
    var midX = (bolt.topX + bolt.botX) / 2, midY = (bolt.topY + bolt.botY) / 2;
    var theta = Math.atan2(-dx, dy);
    var aClamped = Math.min(1, inten);
    getTribTextures();
    var glowV = getTribGlowTex('violet');

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // Mây phát sáng từ bên trong quanh miệng tia.
    if (glowV) {
      ctx.globalAlpha = 0.5 * aClamped;
      ctx.drawImage(glowV, bolt.topX - 175, bolt.topY - 28, 350, 195);
      ctx.globalAlpha = 0.35 * aClamped;
      ctx.drawImage(glowV, bolt.topX - 95, bolt.topY - 12, 190, 110);
    }
    // Vũng sáng tại điểm chạm.
    ctx.fillStyle = 'rgba(178, 142, 255, ' + (0.20 * aClamped).toFixed(3) + ')';
    ctx.beginPath();
    ctx.ellipse(bolt.botX, bolt.botY + 6, 76, 19, 0, 0, Math.PI * 2);
    ctx.fill();
    if (glowV) {
      ctx.globalAlpha = 0.55 * aClamped;
      ctx.drawImage(glowV, bolt.botX - 62, bolt.botY - 62, 124, 124);
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    // Thân tia: ảnh sinh thật; lượt hai 'lighter' nhẹ cho bloom.
    var imgs = [assets.loi_kiep_1, assets.loi_kiep_2, assets.loi_kiep_3, assets.loi_kiep_4];
    var img = imgs[Math.max(0, Math.min(3, bolt.variant || 0))];
    ctx.save();
    ctx.translate(midX, midY);
    ctx.rotate(theta);
    if (bolt.flip) ctx.scale(-1, 1);
    if (img && img.complete && img.naturalWidth > 0) {
      var drawH = len * 1.05;
      var drawW = drawH * (img.naturalWidth / img.naturalHeight) * (0.8 + 0.38 * p01);
      ctx.globalAlpha = aClamped;
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.3 * aClamped;
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    } else {
      // Đường lùi tối thiểu khi ảnh chưa về kịp (cảnh không bao giờ
      // trống tia): một nét trắng–tím dày có hào quang.
      ctx.globalAlpha = aClamped;
      ctx.strokeStyle = 'rgba(196, 168, 255, 0.8)';
      ctx.lineWidth = 7;
      ctx.shadowColor = 'rgba(168, 130, 255, 0.9)';
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.moveTo(-dx / 2, -dy / 2);
      ctx.lineTo(dx / 2, dy / 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.lineWidth = 2.4;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.moveTo(-dx / 2, -dy / 2);
      ctx.lineTo(dx / 2, dy / 2);
      ctx.stroke();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // Vòng 3: vẽ các cung điện đang sống trong mây (pha tụ + pha đánh) —
  // bụng mây phát sáng đúng tông quanh mỗi cung rồi mới tới thân cung.
  function drawTribArcs(tr, px, py, visStrength) {
    if (!tr.arcs.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < tr.arcs.length; i++) {
      var arc = tr.arcs[i];
      var u = Math.min(1, arc.t / arc.dur);
      var env = Math.pow(Math.sin(Math.PI * u), 0.7);
      var flick = 0.72 + 0.28 * Math.sin(arc.t * 150 + arc.seed * 23);
      var a = env * flick * visStrength;
      if (a <= 0.02) continue;
      var cx = px + arc.dx, cy = py + arc.dy;
      var glow = getTribGlowTex(arc.vi === 2 ? 'pink' : 'violet');
      if (glow) {
        ctx.globalAlpha = 0.32 * a;
        ctx.drawImage(glow, cx - arc.w * 0.55, cy - arc.w * 0.17, arc.w * 1.1, arc.w * 0.34);
      }
      var img = arc.img;
      var swPx = img.naturalWidth * arc.sw;
      var sxPx = img.naturalWidth * arc.sx;
      var dh = arc.w * (img.naturalHeight / swPx);
      ctx.save();
      ctx.translate(cx, cy);
      if (arc.flip) ctx.scale(-1, 1);
      ctx.globalAlpha = 0.95 * a;
      ctx.drawImage(img, sxPx, 0, swPx, img.naturalHeight, -arc.w / 2, -dh / 2, arc.w, dh);
      ctx.restore();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // Vòng 3: vụ nổ của tia cuối — khung tỏa tròn trắng–tím nở bung tại
  // điểm chạm + vệt tia lửa văng (theo khung cao trào của video mẫu).
  function drawTribBurst(tr) {
    if (tr.burstSparks.length) {
      ctx.save();
      ctx.lineCap = 'round';
      for (var i = 0; i < tr.burstSparks.length; i++) {
        var s = tr.burstSparks[i];
        var a = Math.max(0, 1 - s.t / s.dur);
        if (a <= 0.01) continue;
        ctx.strokeStyle = (i % 3 === 0)
          ? 'rgba(255, 255, 255, ' + (0.85 * a).toFixed(3) + ')'
          : 'rgba(216, 182, 255, ' + (0.8 * a).toFixed(3) + ')';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x - s.vx * 0.045, s.y - s.vy * 0.045);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (!tr.burst) return;
    var u = Math.min(1, tr.burst.t / 0.5);
    var ease = 1 - Math.pow(1 - u, 3);
    var dia = 110 + ease * 430;
    var alpha = Math.pow(1 - u, 1.25) * 0.95;
    var img = assets.bung_no;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.globalAlpha = alpha;
      ctx.drawImage(img, tr.burst.x - dia / 2, tr.burst.y - 14 - dia / 2, dia, dia);
    }
    var glowV = getTribGlowTex('violet');
    if (glowV) {
      ctx.globalAlpha = 0.5 * (1 - u);
      var gd = 150 * (1 - u * 0.4);
      ctx.drawImage(glowV, tr.burst.x - gd / 2, tr.burst.y - 14 - gd / 2, gd, gd);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function renderTribulation() {
    if (!tribulation || !player || !ctx) return;
    var tr = tribulation;
    var px = player.x;
    var py = player.y;

    // Mức tụ mây theo pha: gather 0->1, bolts giữ 1, outcome tan dần.
    var gatherP = 0;
    if (tr.phase === 'gather') gatherP = Math.min(1, tr.t / tr.gatherDur);
    else if (tr.phase === 'bolts') gatherP = 1;
    else gatherP = Math.max(0, 1 - (tr.outcomeT / tr.outcomeDur));

    ctx.save();

    // =========================================================================
    // Đợt KIẾP VÂN vòng 4 — Việc 3: Không khí bão toàn cảnh (giảm sáng nền +
    // tối viền) ở mức trình diễn thuần túy để khối mây đúng tông mẫu.
    // Kết thúc cảnh tự động trả toàn bộ cảnh về trạng thái ban đầu.
    // =========================================================================
    var stormP = (tr.phase === 'outcome')
      ? Math.max(0, 1 - (tr.outcomeT / tr.outcomeDur))
      : gatherP;

    if (stormP > 0.01) {
      // 1. Lớp phủ tối nền giông bão (chìm tông cả bản đồ, cây cối, mặt đất)
      var darkA = 0.44 * stormP;
      ctx.fillStyle = 'rgba(6, 8, 16, ' + darkA.toFixed(3) + ')';
      ctx.fillRect(camera.x - 60, camera.y - 60, camera.viewportW + 120, camera.viewportH + 120);

      // 2. Tối viền (vignette giông bão) tỏa từ tâm người chơi ra ngoài
      var vigGrad = ctx.createRadialGradient(
        px, py - 90, camera.viewportW * 0.28,
        px, py - 90, camera.viewportW * 1.05
      );
      vigGrad.addColorStop(0, 'rgba(4, 5, 12, 0)');
      vigGrad.addColorStop(0.55, 'rgba(4, 5, 12, ' + (0.22 * stormP).toFixed(3) + ')');
      vigGrad.addColorStop(1, 'rgba(4, 5, 12, ' + (0.50 * stormP).toFixed(3) + ')');
      ctx.fillStyle = vigGrad;
      ctx.fillRect(camera.x - 60, camera.y - 60, camera.viewportW + 120, camera.viewportH + 120);
    }

    // =========================================================================
    // Đợt KIẾP VÂN vòng 4 — Việc 1 & 2: Làm lại toàn bộ lớp mây kiếp
    // Bộ mây bão 3 tầng có thể tích thật:
    //  - Tầng 1 (xa): Trần bão xa (fx-kiep-van4-xa.png) che phủ vòm trời phía trên
    //  - Tầng 2 (trung): Bụng mây / miệng xoáy (fx-kiep-van4-bung.png) ngay trên đầu nhân vật
    //  - Tầng 3 (gần): Hai cụm mây cuộn trào có gờ sáng lạnh (fx-kiep-van4-gan-1/2)
    // =========================================================================
    var imgXa = assets.kiep_van4_xa;
    var imgBung = assets.kiep_van4_bung;
    var imgGan1 = assets.kiep_van4_gan_1;
    var imgGan2 = assets.kiep_van4_gan_2;

    var kv4Ready = imgXa && imgXa.complete && imgXa.naturalWidth > 0 &&
                   imgBung && imgBung.complete && imgBung.naturalWidth > 0 &&
                   imgGan1 && imgGan1.complete && imgGan1.naturalWidth > 0 &&
                   imgGan2 && imgGan2.complete && imgGan2.naturalWidth > 0;

    if (kv4Ready) {
      var isOutcome = (tr.phase === 'outcome');
      var op = isOutcome ? (tr.outcomeT / tr.outcomeDur) : 0;
      var opEase = tribSmooth(op);
      var cloudAlpha = isOutcome ? Math.max(0, 1 - op * 1.1) : (0.40 + 0.58 * gatherP);
      var tearX = isOutcome ? (opEase * 380) : 0;

      // Hơi sương mờ tầng nền
      var mist = assets.kiep_suong;
      if (mist && mist.complete && mist.naturalWidth > 0 && !isOutcome) {
        var mistW = Math.max(camera.viewportW * 1.5, 780);
        var mistH = mistW * mist.naturalHeight / mist.naturalWidth;
        var mistX = px + Math.sin(tr.t * 0.08 + tr.seed) * 20;
        ctx.save();
        ctx.globalAlpha = 0.12 * gatherP;
        ctx.drawImage(mist, mistX - mistW / 2, py - 240 - mistH / 2, mistW, mistH);
        ctx.restore();
      }

      // 1. Tầng xa: Trần bão kéo tới che phủ bầu trời phía trên
      var ceilW = Math.max(camera.viewportW * 1.45, 820);
      var ceilH = ceilW * (imgXa.naturalHeight / imgXa.naturalWidth);
      var ceilBaseY = camera.y - 40 + (1 - gatherP) * -80;
      var ceilSwayX = Math.sin(tr.t * 0.08 + tr.seed) * 16;
      var cxCenter = camera.x + camera.viewportW / 2 + ceilSwayX;

      ctx.save();
      ctx.globalAlpha = cloudAlpha * 0.96;
      if (!isOutcome || tearX < 1) {
        ctx.drawImage(imgXa, cxCenter - ceilW / 2, ceilBaseY, ceilW, ceilH);
      } else {
        // Pha kết: xé mở trần bão làm hai nửa tách về hai phía
        var halfNatW = imgXa.naturalWidth / 2;
        var halfDrawW = ceilW / 2;
        ctx.drawImage(imgXa, 0, 0, halfNatW, imgXa.naturalHeight,
          cxCenter - halfDrawW - tearX, ceilBaseY, halfDrawW, ceilH);
        ctx.drawImage(imgXa, halfNatW, 0, halfNatW, imgXa.naturalHeight,
          cxCenter + tearX, ceilBaseY, halfDrawW, ceilH);
      }
      ctx.restore();

      // 2. Tầng trung: Bụng mây / xoáy sấm ngay phía trên đầu nhân vật
      var bungBaseW = 440;
      var bungW = (bungBaseW + Math.sin(tr.t * 0.35 + tr.seed) * 14) * (0.82 + 0.18 * gatherP);
      var bungH = bungW * (imgBung.naturalHeight / imgBung.naturalWidth);
      var bungCX = px + Math.sin(tr.t * 0.12 + tr.seed) * 8;
      var bungCY = py - 335 + Math.sin(tr.t * 0.16 + tr.seed) * 6;

      ctx.save();
      ctx.globalAlpha = cloudAlpha;
      if (!isOutcome || tearX < 1) {
        ctx.save();
        ctx.translate(bungCX, bungCY);
        ctx.rotate(tr.t * 0.04 + tr.seed);
        ctx.drawImage(imgBung, -bungW / 2, -bungH / 2, bungW, bungH);
        ctx.restore();
      } else {
        var bScale = 1 + opEase * 0.35;
        var bW = bungW * bScale;
        var bH = bungH * bScale;
        var halfBW = bW / 2;
        var halfBNat = imgBung.naturalWidth / 2;
        ctx.drawImage(imgBung, 0, 0, halfBNat, imgBung.naturalHeight,
          bungCX - halfBW - tearX * 0.9, bungCY - bH / 2, halfBW, bH);
        ctx.drawImage(imgBung, halfBNat, 0, halfBNat, imgBung.naturalHeight,
          bungCX + tearX * 0.9, bungCY - bH / 2, halfBW, bH);
      }
      ctx.restore();

      // Bụng mây phát sáng từ bên trong khi sét giáng
      if (tr.bolt) {
        getTribTextures();
        var glowV2 = getTribGlowTex('violet');
        if (glowV2) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.40 * Math.min(1, boltIntensity(tr.bolt));
          ctx.drawImage(glowV2, bungCX - 210, bungCY - 130, 420, 260);
          ctx.restore();
        }
      }

      // 3. Tầng gần: Các cụm mây cuộn trào có gờ sáng lạnh (nổi khối, tương phản)
      ctx.save();
      ctx.globalAlpha = cloudAlpha;

      // Cụm gần A (bên trái): dải mây ngang gờ sáng trên
      var c1W = 380;
      var c1H = c1W * (imgGan1.naturalHeight / imgGan1.naturalWidth);
      var c1X = px - 130 - (1 - gatherP) * 50 - tearX * 1.1 + Math.sin(tr.t * 0.18) * 8;
      var c1Y = py - 280 + Math.sin(tr.t * 0.22) * 5;
      ctx.drawImage(imgGan1, c1X - c1W / 2, c1Y - c1H / 2, c1W, c1H);

      // Cụm gần B (bên phải): lật ngang đối xứng, gờ sáng viền ngoài
      var c2W = 360;
      var c2H = c2W * (imgGan1.naturalHeight / imgGan1.naturalWidth);
      var c2X = px + 130 + (1 - gatherP) * 50 + tearX * 1.1 + Math.sin(tr.t * 0.15 + 1.2) * 8;
      var c2Y = py - 265 + Math.sin(tr.t * 0.20 + 0.8) * 5;
      ctx.save();
      ctx.translate(c2X, c2Y);
      ctx.scale(-1, 1);
      ctx.drawImage(imgGan1, -c2W / 2, -c2H / 2, c2W, c2H);
      ctx.restore();

      // Cụm gần C (phía trên / đe mây): đe mây cuộn tầng sâu
      var c3W = 320;
      var c3H = c3W * (imgGan2.naturalHeight / imgGan2.naturalWidth);
      var c3X = px + 25 + Math.sin(tr.t * 0.10 + 2.1) * 10;
      var c3Y = py - 380 - (isOutcome ? tearX * 0.6 : 0) + Math.sin(tr.t * 0.14) * 6;
      ctx.drawImage(imgGan2, c3X - c3W / 2, c3Y - c3H / 2, c3W, c3H);

      ctx.restore();
    } else {
      // Đường lùi khi ảnh đợt 4 chưa nạp xong
      var cloudR;
      if (tr.phase === 'gather') cloudR = 430 - 290 * gatherP;
      else if (tr.phase === 'bolts') cloudR = 140;
      else cloudR = 140 + 400 * (tr.outcomeT / tr.outcomeDur);
      var cloudAlphaOld = tr.phase === 'outcome' ? 0.55 * gatherP : 0.28 + 0.3 * gatherP;
      var kiepImgs = [assets.kiep_van_1, assets.kiep_van_2, assets.kiep_van_3];
      var kiepReady = false;
      for (var ki = 0; ki < kiepImgs.length; ki++) {
        if (kiepImgs[ki] && kiepImgs[ki].complete && kiepImgs[ki].naturalWidth > 0) { kiepReady = true; break; }
      }
      if (kiepReady) {
        for (var ci = 0; ci < 9; ci++) {
          var ang = (ci / 9) * Math.PI * 2 + tr.seed + tr.t * 0.12;
          var cxp = px + Math.cos(ang) * cloudR;
          var cyp = py - 150 + Math.sin(ang) * cloudR * 0.30 + Math.sin(tr.t * 0.5 + ci * 2.1) * 4;
          var imgK = kiepImgs[ci % 3] || kiepImgs[0];
          if (!imgK || !imgK.complete || !imgK.naturalWidth) continue;
          var drawW = 2 * (120 + (ci % 3) * 36) * ((ci % 3) === 2 ? 0.82 : 1.06);
          var drawH = drawW * imgK.naturalHeight / imgK.naturalWidth;
          ctx.save();
          ctx.globalAlpha = cloudAlphaOld;
          ctx.translate(cxp, cyp);
          ctx.rotate(tr.t * 0.05 * (ci % 2 === 0 ? 1 : -1) + ci * 0.35);
          if (ci % 2 === 1) ctx.scale(-1, 1);
          ctx.drawImage(imgK, -drawW / 2, -drawH / 2, drawW, drawH);
          ctx.restore();
        }
      } else {
        for (var ci2 = 0; ci2 < 9; ci2++) {
          var ang2 = (ci2 / 9) * Math.PI * 2 + tr.seed + tr.t * 0.12;
          var cxp2 = px + Math.cos(ang2) * cloudR;
          var cyp2 = py - 150 + Math.sin(ang2) * cloudR * 0.30;
          var crx2 = 120 + (ci2 % 3) * 36;
          var cry2 = 34 + (ci2 % 4) * 7;
          ctx.fillStyle = 'rgba(24, 22, 38, ' + cloudAlphaOld.toFixed(3) + ')';
          ctx.beginPath();
          ctx.ellipse(cxp2, cyp2, crx2, cry2, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Vòng 3: cung điện bò TRONG mây ở pha tụ + pha đánh, bụng mây phát
    // sáng theo cung (lớp còn thiếu hẳn ở hai vòng trước).
    if (tr.phase !== 'outcome') {
      drawTribArcs(tr, px, py, tr.phase === 'gather' ? 0.35 + 0.65 * gatherP : 0.95);
    }

    // Tia lôi kiếp đang đánh xuống — Đợt KIẾP VÂN vòng 3: HÌNH SINH
    // THẬT trắng–tím (thay polyline hai nét của T2 và đường thủ tục ba
    // lớp của vòng 2 — cả hai đã bị Bui bác).
    if (tr.bolt) drawLightningBolt(tr.bolt, px, py);

    // Vụ nổ của tia cuối (nở bung + vệt lửa) — thuần lớp vẽ.
    drawTribBurst(tr);

    // Hạt điện tóe ở điểm chạm (tông trắng–tím theo ngôn ngữ mẫu).
    for (var si = 0; si < tr.sparks.length; si++) {
      var spark = tr.sparks[si];
      var sa = Math.max(0, 1 - spark.t / spark.dur);
      ctx.fillStyle = 'rgba(208, 188, 255, ' + (0.85 * sa).toFixed(3) + ')';
      ctx.fillRect(spark.x - 1.6, spark.y - 1.6, 3.2, 3.2);
    }

    // Pha kết — Đợt KIẾP VÂN vòng 2 + vòng 3: hào quang VÀNG làm lại
    // toàn bộ (thay cột gradient chữ nhật + nét elip phẳng cũ): quầng
    // sáng đất, hai vòng hào quang tỏa nhiều lớp, nắng vàng xuyên khe
    // mây xé xuống, cột sáng mép mềm, hào quang ôm nhân vật ĐANG BAY ở
    // độ cao playerLiftY, hạt sáng bay lên + mưa tia lửa vàng rơi. Mây
    // tan theo vòng tròn ở trên giữ nguyên của vòng 1.
    if (tr.phase === 'outcome') {
      var op = tr.outcomeT / tr.outcomeDur;
      // Bao sáng chung: bốc nhanh, giữ đỉnh giữa pha (trùng lúc nhân vật
      // lơ lửng ở đỉnh), tắt hẳn cuối pha.
      var beamEnv = tribSmooth(op / 0.16) * (1 - tribSmooth((op - 0.6) / 0.4));
      var liftHere = playerLiftY;
      getTribTextures();
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // Quầng sáng dẹt trên mặt đất dưới nhân vật.
      ctx.globalAlpha = 0.22 * beamEnv;
      ctx.drawImage(tribGlowTex, px - 110, py - 34, 220, 68);

      // Hai vòng hào quang lan trên mặt đất: vòng chính + vòng phụ trễ
      // nhịp, mỗi vòng ba lớp (tỏa mềm / dải chính / lõi mảnh).
      var ringSpecs = [
        { o: op, maxR: 512, a: 1 },
        { o: Math.max(0, (op - 0.22) / 0.78), maxR: 330, a: 0.55 }
      ];
      for (var ri = 0; ri < ringSpecs.length; ri++) {
        var rs = ringSpecs[ri];
        if (rs.o <= 0) continue;
        var rr = 24 + (1 - Math.pow(1 - rs.o, 2.2)) * rs.maxR;
        var rEnv = Math.pow(Math.max(0, Math.sin(Math.PI * Math.min(1, rs.o * 1.08))), 0.8) * rs.a;
        if (rEnv <= 0.01) continue;
        var ry = (py - 8);
        var squash = 0.36;
        ctx.shadowColor = 'rgba(255, 220, 140, 0.8)';
        ctx.strokeStyle = 'rgba(255, 214, 130, ' + (0.10 * rEnv).toFixed(3) + ')';
        ctx.lineWidth = 30;
        ctx.shadowBlur = 24;
        ctx.beginPath(); ctx.ellipse(px, ry, rr, rr * squash, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = 'rgba(255, 226, 156, ' + (0.42 * rEnv).toFixed(3) + ')';
        ctx.lineWidth = 9;
        ctx.beginPath(); ctx.ellipse(px, ry, rr, rr * squash, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 250, 224, ' + (0.8 * rEnv).toFixed(3) + ')';
        ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.ellipse(px, ry, rr, rr * squash, 0, 0, Math.PI * 2); ctx.stroke();
      }

      // Vòng 3: nắng VÀNG xuyên xuống từ khe mây xé phía trên (god rays
      // của video mẫu) — 5 dải xòe quạt, sáng nhất ở miệng khe (lật
      // ngược kết cấu cột để đầu sáng nằm trên), lắc rất nhẹ. Miệng khe
      // neo ở py−380: ngay trên vành mây đang tan (vành vươn tới ~py−312)
      // để đầu sáng của các dải nằm trong khung nhìn điện thoại.
      var riftX = px + Math.sin(tr.outcomeT * 0.8) * 6;
      var riftY = py - 380;
      var shaftSpecs = [
        { a: -0.46, w: 34 }, { a: -0.22, w: 50 }, { a: 0, w: 66 },
        { a: 0.22, w: 50 }, { a: 0.46, w: 34 }
      ];
      for (var gi = 0; gi < shaftSpecs.length; gi++) {
        var sh = shaftSpecs[gi];
        ctx.save();
        ctx.translate(riftX, riftY);
        ctx.rotate(sh.a + Math.sin(tr.outcomeT * 0.6 + gi * 1.7) * 0.02);
        ctx.globalAlpha = (0.16 + 0.04 * Math.sin(tr.outcomeT * 1.1 + gi * 1.9)) * beamEnv;
        ctx.drawImage(tribBeamTex, -sh.w / 2, 500, sh.w, -500);
        ctx.restore();
      }
      ctx.globalAlpha = 1;

      // Hào quang ôm nhân vật đang lơ lửng + vòng hào quang trên đầu.
      // Độ đậm đã hiệu chỉnh sau lượt soi đầu: cột + quầng mà quá tay là
      // cháy trắng nuốt mất nhân vật — giữ mức nhân vật còn đọc rõ hình.
      var charCY = py - liftHere - 56;
      ctx.globalAlpha = 0.2 * beamEnv;
      ctx.drawImage(tribGlowTex, px - 115, charCY - 115, 230, 230);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(255, 236, 180, ' + (0.55 * beamEnv).toFixed(3) + ')';
      ctx.lineWidth = 3;
      ctx.shadowColor = 'rgba(255, 226, 150, 0.9)';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.ellipse(px, py - liftHere - 122, 30, 9, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Cột sáng chính: lớp tỏa rộng mờ + lõi mép mềm, bề rộng thở nhẹ.
      var beamW = 96 * (0.93 + 0.07 * Math.sin(tr.outcomeT * 3.1));
      var beamSway = Math.sin(tr.outcomeT * 0.9) * 3;
      ctx.globalAlpha = 0.13 * beamEnv;
      ctx.drawImage(tribBeamTex, px - beamW * 0.95 + beamSway, py - 466, beamW * 1.9, 472);
      ctx.globalAlpha = 0.4 * beamEnv;
      ctx.drawImage(tribBeamTex, px - beamW / 2 + beamSway, py - 466, beamW, 472);
      ctx.globalAlpha = 1;

      // Hạt sáng bay lên trong cột.
      for (var pi = 0; pi < tr.motes.length; pi++) {
        var mote = tr.motes[pi];
        var ma = Math.max(0, 1 - mote.t / mote.dur) * 0.8 * beamEnv;
        if (ma <= 0.01) continue;
        ctx.fillStyle = 'rgba(255, 246, 214, ' + ma.toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(mote.x, mote.y, mote.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Vòng 3: mưa tia lửa VÀNG rơi từ khe mây xuống quanh nhân vật.
      ctx.lineCap = 'round';
      for (var rdi = 0; rdi < tr.rain.length; rdi++) {
        var drop = tr.rain[rdi];
        var ra = 0.8 * beamEnv * Math.min(1, (py + 6 - drop.y) / 40 + 0.3);
        if (ra <= 0.01) continue;
        ctx.strokeStyle = 'rgba(255, 226, 150, ' + ra.toFixed(3) + ')';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(drop.x, drop.y);
        ctx.lineTo(drop.x + 1.5, drop.y + drop.len);
        ctx.stroke();
      }

      ctx.restore();
    }

    // Chớp sáng trắng toàn khung ngay khoảnh khắc tia chạm đất.
    if (tr.flash > 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, ' + (0.38 * tr.flash).toFixed(3) + ')';
      ctx.fillRect(camera.x - 60, camera.y - 60, camera.viewportW + 120, camera.viewportH + 120);
    }

    ctx.restore();
  }

  function tryBreakthrough(opts) {
    if (!player) return { ok: false, msg: 'Chưa khởi tạo nhân vật' };
    opts = opts || {};

    var keys = ['kim', 'moc', 'thuy', 'hoa', 'tho'];
    var minTuVi = Infinity;
    for (var i = 0; i < keys.length; i++) {
      var v = (player.paths && player.paths[keys[i]] && player.paths[keys[i]].tuVi) || 0;
      if (v < minTuVi) minTuVi = v;
    }

    if (minTuVi < 900) {
      var msgLow = 'Chưa đủ tu vi để đột phá — cả 5 hệ phải đạt 900 tu vi (hiện tại yếu nhất: ' + minTuVi + '/900).';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgLow);
      }
      return { ok: false, reason: 'insufficient_tuvi', minTuVi: minTuVi, msg: msgLow };
    }

    var hasPill = stateAPI.hasItemInBag(player, 'truc-co-dan', 1);
    if (!hasPill) {
      var msgNoPill = 'Thiếu Trúc Cơ Đan — hãy tìm Chấp Sự tại Tông Môn để luyện đan.';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgNoPill);
      }
      return { ok: false, reason: 'missing_pill', msg: msgNoPill };
    }

    // Đợt T2 — PHÁN CỦA BUI 14:12 ngày 2026-11-10: "Giữ 100% như hiện tại,
    // chỉ thêm độ kiếp diễn thật". Tỉ lệ cấu hình ở js/dotpha.js CONFIG
    // khóa 1.0: đủ hai điều kiện ở trên là CHẮC CHẮN thành công — hàm này
    // KHÔNG có nhánh thất bại và KHÔNG có đường mã án phạt nào (bản nháp
    // tỉ lệ 80% + phạt nửa nguyên liệu + đan phụ trợ đã hủy theo lệnh Bui,
    // ghi lại trong báo cáo đợt t2-report.md). Viên đan tiêu hao, cảnh độ
    // kiếp 3 tia diễn kèm, nhãn Trúc Cơ mở tại đây như luật REALMFIX.
    var dpAPI = getDotPhaAPI();
    var rate = (dpAPI && dpAPI.CONFIG && typeof dpAPI.CONFIG.successRate === 'number')
      ? dpAPI.CONFIG.successRate : 1;
    var roll = dpAPI ? dpAPI.rollOnce(opts) : Math.random();

    stateAPI.removeItemFromBag(player, 'truc-co-dan', 1);
    startTribulation();

    player.realm = 'Trúc Cơ Sơ Kỳ';
    if (stateAPI.setMocIndex) stateAPI.setMocIndex(player, 10);
    if (player.quests) {
      player.quests.mainStage = 10;
    }
    // Đợt E1: đột phá cảnh giới luôn thưởng vũ khí của cảnh giới mới.
    try {
      var tbAPI = (typeof window !== 'undefined' && window.GameTrangBi) ? window.GameTrangBi : (typeof global !== 'undefined' && global.GameTrangBi ? global.GameTrangBi : (typeof require !== 'undefined' ? require('./trangbi.js') : null));
      if (tbAPI && tbAPI.grantBreakthroughWeapon) tbAPI.grantBreakthroughWeapon(player, 2);
    } catch (e) {}
    stateAPI.savePlayer(player);

    // Đợt ƯU TIÊN: đột phá Trúc Cơ thành công mà chưa chọn đường tu thì mở
    // nghi lễ chọn đường 1 lần (setTimeout để bảng Đột Phá đóng trước;
    // GameDuongTu tự ghi cờ đã mời để không mở lại).
    if (typeof window !== 'undefined' && window.GameDuongTu && typeof window.GameDuongTu.maybeOfferRitual === 'function') {
      setTimeout(function () {
        try { window.GameDuongTu.maybeOfferRitual(player); } catch (e) {}
      }, 800);
    }

    if (audioAPI) audioAPI.playChime();
    spawnFloatingText('ĐỘT PHÁ TRÚC CƠ ĐẠI THÀNH!', player.x, player.y - 45, '#ffe9a8');
    var successMsg = 'Thiên địa rung chuyển! Đã đột phá thành công Trúc Cơ Sơ Kỳ!';
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast(successMsg);
      window.GameUI.refreshHUD();
    }
    return { ok: true, realm: 'Trúc Cơ Sơ Kỳ', newRealm: 'Trúc Cơ Sơ Kỳ', msg: successMsg, rate: rate, roll: roll };
  }

  // Đợt T3: module Đột Phá Kim Đan (js/kimdan.js) giữ công thức, phẩm đan,
  // bảng đột phá và trận tâm ma; engine là nơi duy nhất ÁP kết quả kết đan
  // (khuôn tryBreakthrough của Trúc Cơ).
  function getKimDanAPI() {
    if (typeof window !== 'undefined' && window.GameKimDan) return window.GameKimDan;
    if (typeof global !== 'undefined' && global.GameKimDan) return global.GameKimDan;
    if (typeof require !== 'undefined') {
      try { return require('./kimdan.js'); } catch (e) { return null; }
    }
    return null;
  }

  /**
   * KẾT ĐAN — áp kết quả đột phá Kim Đan sau khi người chơi đã THẮNG TÂM MA
   * trong Bảng Đột Phá Kim Đan (js/kimdan.js). Mọi điều kiện được kiểm LẠI
   * tại đây (module dẫn luồng không phải nguồn tin cậy): mốc đúng 13 (Trúc
   * Cơ Viên Mãn), năm đường đầy trần mốc, còn giữ Ngũ Hành Quy Nguyên Đan
   * và cờ thắng tâm ma. Theo luật Bui đợt T2: đủ điều kiện là CHẮC CHẮN
   * thành công (tỉ lệ khóa 1.0 trong kimdan.js CONFIG) — không nhánh thất
   * bại, không án phạt; đan chỉ tiêu hao TẠI THỜI ĐIỂM NÀY. Phẩm Kim Đan =
   * phẩm của viên đan (tính theo Hài Hòa lúc luyện, kimdan.js ghi vào
   * player.kimDan.pillPham). Độ kiếp 5 TIA diễn kèm (hồ sơ 05D §3), nhãn
   * Kim Đan mở tại đây như luật REALMFIX/DOTPHA-LABEL.
   */
  function tryKimDanBreakthrough(opts) {
    opts = opts || {};
    var p = opts.player || player;
    if (!p) return { ok: false, msg: 'Chưa khởi tạo nhân vật' };
    var st = stateAPI || (typeof window !== 'undefined' ? window.GameState : (typeof require !== 'undefined' ? require('./state.js') : null));

    var moc = st && st.getMocIndex ? st.getMocIndex(p) : 0;
    if (moc !== 13) {
      var msgMoc = 'Đột phá Kim Đan chỉ mở ở mốc Trúc Cơ Viên Mãn (mốc 13).';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgMoc);
      }
      return { ok: false, reason: 'wrong_moc', msg: msgMoc };
    }

    var cap = st && st.getMocCap ? st.getMocCap(p) : 2500;
    var keys = ['kim', 'moc', 'thuy', 'hoa', 'tho'];
    var minTuVi = Infinity;
    for (var i = 0; i < keys.length; i++) {
      var v = (p.paths && p.paths[keys[i]] && p.paths[keys[i]].tuVi) || 0;
      if (v < minTuVi) minTuVi = v;
    }
    if (minTuVi < cap) {
      var msgLow = 'Chưa đủ tu vi để kết đan — cả 5 hệ phải đầy trần ' + cap + ' (hiện tại yếu nhất: ' + minTuVi + '/' + cap + ').';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgLow);
      }
      return { ok: false, reason: 'insufficient_tuvi', minTuVi: minTuVi, msg: msgLow };
    }

    var hasPill = st && st.hasItemInBag ? st.hasItemInBag(p, 'ngu-hanh-quy-nguyen-dan', 1) : false;
    if (!hasPill) {
      var msgNoPill = 'Thiếu Ngũ Hành Quy Nguyên Đan — hãy luyện tại Đan Phòng Tông Môn (5 Nguyên Tinh + 2 Nước Ốc Đảo Tinh Khiết + 1.500 Linh Thạch).';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgNoPill);
      }
      return { ok: false, reason: 'missing_pill', msg: msgNoPill };
    }

    if (!opts.tamMaWon) {
      var msgTM = 'Phải thắng tâm ma trước khi kết đan — hãy vào cảnh giới tâm ma trong Bảng Đột Phá Kim Đan.';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgTM);
      }
      return { ok: false, reason: 'tam_ma_required', msg: msgTM };
    }

    var kdAPI = getKimDanAPI();
    var kd = st && st.ensureKimDan ? st.ensureKimDan(p) : (p.kimDan || {});
    // Phẩm của viên đan đã luyện; đường luyện chuẩn luôn ghi phẩm >= 1 —
    // phòng hờ đan lọt vào túi qua đường khác thì tối thiểu Nhất phẩm.
    var pham = (kd && kd.pillPham >= 1) ? kd.pillPham : 1;
    var phamName = (kdAPI && kdAPI.PHAM_NAMES && kdAPI.PHAM_NAMES[pham]) || '';

    if (st && st.removeItemFromBag) st.removeItemFromBag(p, 'ngu-hanh-quy-nguyen-dan', 1);
    if (kd) {
      kd.pham = pham;
      kd.pillPham = 0;
      kd.focus = null;
    }
    startTribulation(5);

    p.realm = 'Kim Đan Sơ Kỳ';
    // Đợt T3: mốc tiểu đột phá chuyển sang giai đoạn Kim Đan đầu tiên
    // (mốc 14, trần 3.700/đường — thang trần đã có sẵn từ đợt T1).
    if (st && st.setMocIndex) st.setMocIndex(p, 14);
    if (st && st.savePlayer) st.savePlayer(p);

    if (audioAPI) audioAPI.playChime();
    var px = (p && typeof p.x === 'number') ? p.x : 0;
    var py = (p && typeof p.y === 'number') ? p.y : 0;
    if (typeof spawnFloatingText === 'function') {
      spawnFloatingText('KẾT ĐAN ĐẠI THÀNH — ' + phamName.toUpperCase() + '!', px, py - 45, '#ffe9a8');
    }
    var successMsg = 'Năm nguyên tinh quy nguyên, lôi kiếp năm tia đã tan — đã kết Kim Đan Sơ Kỳ, phẩm đan: ' + phamName + ' (theo cả đời)!';
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast(successMsg);
      window.GameUI.refreshHUD();
    }
    return { ok: true, realm: 'Kim Đan Sơ Kỳ', newRealm: 'Kim Đan Sơ Kỳ', pham: pham, msg: successMsg };
  }

  function exchangePill(elem) {
    if (!player) return { ok: false, msg: 'Chưa khởi tạo nhân vật' };
    // Đợt M2 (§2.5 điểm 3): Linh Thạch còn khóa thì từ chối đổi đan, không trừ tiền.
    var mdGate = getMoDauAPI();
    if (mdGate && mdGate.isLinhThachLocked && mdGate.isLinhThachLocked(player)) {
      var msgLocked = 'Linh Thạch còn khóa — qua đêm oán linh mới dùng được.';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgLocked);
      }
      return { ok: false, reason: 'linh_thach_locked', msg: msgLocked };
    }
    var valid = ['kim', 'moc', 'thuy', 'hoa', 'tho'];
    if (valid.indexOf(elem) === -1) {
      return { ok: false, reason: 'invalid_element', msg: 'Hệ không hợp lệ' };
    }
    var cost = 15;
    if ((player.linhThach || 0) < cost) {
      var msgFail = 'Không đủ Linh Thạch — cần 15 Linh Thạch để đổi Tu Luyện Đan (' + elem.toUpperCase() + ').';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msgFail);
      }
      return { ok: false, reason: 'insufficient_linh_thach', msg: msgFail };
    }

    player.linhThach -= cost;
    var itemId = 'dan-' + elem;
    stateAPI.addItemToBag(player, itemId, 1);
    stateAPI.savePlayer(player);

    var elemNames = { kim: 'Kim', moc: 'Mộc', thuy: 'Thủy', hoa: 'Hỏa', tho: 'Thổ' };
    var elemName = elemNames[elem] || elem;
    var msgSuccess = 'Đổi thành công 1 Tu Luyện Đan (' + elemName + ')!';
    if (audioAPI) audioAPI.playChime();
    spawnFloatingText('-15 Linh Thạch', player.x, player.y - 35, '#ff9a5c');
    spawnFloatingText('+1 Tu Luyện Đan', player.x, player.y - 55, '#ffe9a8');

    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast(msgSuccess);
      window.GameUI.refreshHUD();
    }
    return { ok: true, itemId: itemId, msg: msgSuccess };
  }

  // Đợt ƯU TIÊN (2026-11-23) — CÔNG THỨC Trúc Cơ Đan VỀ CHUẨN ĐÃ DUYỆT
  // (Bui duyệt 19:05 ngày 2026-11-01): Linh Chi Sau Núi ×1 + Yêu Đan cấp 1
  // ×1 + Thanh Tâm Thảo ×3 + 30 Linh Thạch, trưởng lão luyện tại tông,
  // thành công 100%. Công thức cũ (3 Linh Chi Rừng + 1 Băng Tủy + 2 Hỏa
  // Tinh Thổ + 1 Nguyên Tinh Mộc + 1 Nguyên Tinh Thủy + 200 Linh Thạch)
  // nặng hơn cả hai bản hồ sơ — đã thay bằng chuẩn duyệt. CHỈ phần công
  // thức trong hàm này được đụng (ngoại lệ theo lệnh trực tiếp); phần còn
  // lại (trừ đồ/cấp đan, thống kê refines, mainStage = 9, lưu game, âm
  // thanh, chữ nổi) giữ nguyên.
  function refineTrucCoDan() {
    if (!player) return { ok: false, reason: 'no_player' };
    var countItem = function (id) {
      return stateAPI ? stateAPI.countItemInBag(player, id) : 0;
    };
    var c1 = countItem('linh-chi-sau-nui');
    var c2 = countItem('yeu-dan-cap-1');
    var c3 = countItem('thanh-tam-thao');
    var lt = player.linhThach || 0;

    if (c1 < 1 || c2 < 1 || c3 < 3 || lt < 30) {
      var msg = 'Chưa đủ nguyên liệu luyện Trúc Cơ Đan (cần 1 Linh Chi Sau Núi, 1 Yêu Đan cấp 1, 3 Thanh Tâm Thảo và 30 Linh Thạch).';
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(msg);
      }
      return { ok: false, reason: 'missing_materials', msg: msg };
    }

    stateAPI.removeItemFromBag(player, 'linh-chi-sau-nui', 1);
    stateAPI.removeItemFromBag(player, 'yeu-dan-cap-1', 1);
    stateAPI.removeItemFromBag(player, 'thanh-tam-thao', 3);
    player.linhThach -= 30;
    stateAPI.addItemToBag(player, 'truc-co-dan', 1);
    if (!player.stats) player.stats = { playSec: 0, kills: 0, bossKills: 0, harvests: 0, refines: 0 };
    player.stats.refines = (player.stats.refines || 0) + 1;

    if (player.quests) {
      player.quests.mainStage = 9;
    }
    stateAPI.savePlayer(player);

    if (audioAPI) audioAPI.playChime();
    spawnFloatingText('Luyện thành Trúc Cơ Đan!', player.x, player.y - 45, '#ffe9a8');
    var successMsg = 'Khai lò luyện đan thành công! Đã nhận 1 Trúc Cơ Đan.';
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast(successMsg);
      window.GameUI.refreshHUD();
    }
    return { ok: true, msg: successMsg };
  }

  function equipItem(a, b) {
    if (!stateAPI || !player) return { ok: false, msg: 'Chưa khởi tạo nhân vật' };
    var res;
    if (typeof b !== 'undefined') {
      res = stateAPI.equipItem(player, a, b);
    } else if (typeof a === 'object' && a !== null) {
      res = stateAPI.equipItem(player, a.containerId || a.container || a.cId, a.slotIndex !== undefined ? a.slotIndex : a.slot);
    } else {
      res = stateAPI.equipItem(player, a);
    }
    if (res.ok) {
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(res.msg);
        window.GameUI.refreshHUD();
      }
    }
    return res;
  }

  function unequipItem(slotName) {
    if (!stateAPI || !player) return { ok: false, msg: 'Chưa khởi tạo nhân vật' };
    var res = stateAPI.unequipItem(player, slotName);
    if (res.ok) {
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(res.msg);
        window.GameUI.refreshHUD();
      }
    }
    return res;
  }

  function pathToPoint(x, y) {
    cancelAutoPath(true);
    cancelTravel();
    return triggerPathTo(x, y, null);
  }

  /** Số ô (1-based) của chiêu trên thanh kỹ năng, 0 nếu không nằm trên thanh. */
  function getSkillSlotNumber(skillId) {
    if (!skillsAPI) return 0;
    // Đợt ƯU TIÊN: đội hình đổi theo đường tu đã chọn nên slotOf cần player.
    var idx = skillsAPI.slotOf(skillId, player);
    return idx >= 0 ? idx + 1 : 0;
  }

  /**
   * Tung kỹ năng từ bàn phím hoặc nút giao diện — Đợt K1: đường ống tổng quát
   * theo registry (js/skills.js), không còn nhánh cứng theo từng chiêu:
   *   kiểm tra mở khóa → kiểm tra tung chiêu thuần (skills.checkCast) →
   *   trừ phí + bắt đầu hồi chiêu → vận chiêu (castState, thanh vận chiêu) →
   *   phát chiêu tại điểm phát (releaseSkill) → đạn/diện/tức thì → trúng đích.
   * Số học giữ nguyên bản live: phí và hồi chiêu tính từ lúc bắt đầu vận,
   * raw = nền công × damage.ratio của chiêu, bạo kích chiêu 5% như cũ.
   */
  // ==========================================================================
  // Đợt ƯU TIÊN (2026-11-23) — BUFF THEO GIỜ CỦA CHIÊU ĐƯỜNG TU (delivery
  // 'self'). Ghi vào player.pathBuffs theo Date.now; deriveStats (state.js)
  // đọc atkUntil cho Huyết Khí Bùng Nổ; sát thương nhận vào đọc
  // shieldUntil/invulnUntil qua hai hàm dưới (móc ở handleMonsterAttackPlayer
  // + nổ telegraph Rễ Trói). Số tạm, chờ Bui chốt.
  // ==========================================================================
  function applyPathBuff(buff, def) {
    if (!player || !buff) return;
    if (!player.pathBuffs) player.pathBuffs = {};
    var now = Date.now();
    var durMs = (buff.durationSec || 0) * 1000;
    if (buff.kind === 'shield') {
      player.pathBuffs.shieldUntil = now + durMs;
      player.pathBuffs.shieldPct = buff.pct || 0;
      spawnFloatingText('Hộ Thể Linh Quang!', player.x, player.y - 45, '#7fd4ff');
    } else if (buff.kind === 'attack') {
      player.pathBuffs.atkUntil = now + durMs;
      player.pathBuffs.atkPct = buff.pct || 0;
      spawnFloatingText('Huyết Khí Bùng Nổ!', player.x, player.y - 45, '#ff9a5c');
    } else if (buff.kind === 'invuln') {
      player.pathBuffs.invulnUntil = now + durMs;
      spawnFloatingText('Bất Diệt Kim Thân!', player.x, player.y - 45, '#ffe9a8');
    }
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast(def.name + ' đã kích hoạt (' + (buff.durationSec || 0) + ' giây).');
    }
  }

  function pathBlocksDamage() {
    return !!(player && player.pathBuffs && player.pathBuffs.invulnUntil && Date.now() < player.pathBuffs.invulnUntil);
  }

  function applyPathDamageReduction(dealt) {
    if (!player || !player.pathBuffs) return dealt;
    if (pathBlocksDamage()) return 0;
    if (player.pathBuffs.shieldUntil && Date.now() < player.pathBuffs.shieldUntil) {
      return Math.round(dealt * (1 - (player.pathBuffs.shieldPct || 0)));
    }
    return dealt;
  }

  // Đợt ƯU TIÊN: thử chiêu đặc trưng ở nghi lễ chọn đường — chỉ xem hiệu
  // ứng tại chỗ (bùng sáng + chữ nổi + âm thanh), không tốn linh lực,
  // không cần mục tiêu/trận thật, không tính hồi chiêu.
  function trialPathSkill(pathId) {
    if (!player || !skillsAPI) return { ok: false, reason: 'no_player' };
    var sigMap = { 'kiem-tu': 'kiem-khi-tram', 'phap-tu': 'ngu-hanh-phap-an', 'the-tu': 'ba-vuong-quyen' };
    var skillId = sigMap[pathId];
    if (!skillId) return { ok: false, reason: 'invalid_path' };
    var def = skillsAPI.getSkill(skillId);
    if (!def) return { ok: false, reason: 'unknown_skill' };
    var elem = skillsAPI.elementOf(def);
    spawnReleaseBurst(player.x, player.y - 30, elem, def.tier);
    spawnFloatingText(def.name + '!', player.x, player.y - 60, '#ffe9a8');
    if (audioAPI) {
      if (def.sfx === 'leafCast' && audioAPI.playLeafCast) audioAPI.playLeafCast();
      else if (def.sfx === 'slash' && audioAPI.playSlash) audioAPI.playSlash();
    }
    return { ok: true, path: pathId, skillId: skillId, msg: 'Đã thử chiêu ' + def.name + ' — ' + (def.desc || '') };
  }

  function castSkill(skillId) {
    if (!player || player.hp <= 0) return;
    if (!skillsAPI) return;
    var def = skillsAPI.getSkill(skillId);
    if (!def) return;
    // Đợt ƯU TIÊN: chiêu bị động (Kiếm Tâm, Kim Cang Thể) luôn hiệu lực,
    // không tung được — chặn tại đây, không trừ phí/hồi chiêu.
    if (def.passive) {
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(def.name + ' là chiêu bị động — luôn có hiệu lực khi đã chọn đường.');
      }
      return;
    }
    // P2D: chặn chiêu sai hệ trong Sảnh/kỳ luận võ.
    if (typeof window !== 'undefined' && window.GameLuanVo && window.GameLuanVo.checkSkill) {
      var _lv = window.GameLuanVo.checkSkill(def);
      if (!_lv.ok) {
        if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast(_lv.msg);
        return;
      }
    }
    var hasPacks = mapData && mapData.monsterPacks && mapData.monsterPacks.length > 0;
    var inLuanVo = (typeof window !== 'undefined' && window.GameLuanVo && (window.GameLuanVo.isInSanhThiDau() || window.GameLuanVo.getMatch()));
    if (!inLuanVo && !hasPacks && mapData.id !== 'rung-doc') {
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Kỹ năng chỉ dùng trong khu vực săn bắn');
      }
      return;
    }

    if (!skillsAPI.isUnlocked(def, player)) {
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Chưa mở khóa chiêu này');
      }
      return;
    }

    var target = null;
    var targetDist = null;
    if (def.targetMode === 'single') {
      target = getSkillTarget(def.range);
      if (target) targetDist = Math.hypot(player.x - target.x, player.y - target.y);
    }

    var verdict = skillsAPI.checkCast(def, {
      casting: !!castState,
      cooldownLeft: skillCds[skillId] || 0,
      resource: def.cost && def.cost.type === 'linhLuc' ? player.linhLuc : 0,
      hasTarget: !!target,
      targetDist: targetDist
    });
    if (!verdict.ok) {
      if (verdict.code === 'cost') {
        if (audioAPI) audioAPI.playDull();
        if (typeof window !== 'undefined' && window.GameUI) {
          var slotNum = getSkillSlotNumber(skillId);
          if (slotNum > 0) window.GameUI.triggerSkillShake(slotNum);
          window.GameUI.showToast(verdict.reason);
        }
      } else if (verdict.code === 'target' || verdict.code === 'range') {
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast(verdict.reason);
        }
      }
      // 'cooldown' / 'casting': im lặng như bản live (bấm lúc đang hồi không báo)
      return;
    }

    // Trừ phí + bắt đầu hồi chiêu ngay khi bắt đầu vận (nhịp bản live giữ nguyên)
    if (def.cost && def.cost.type === 'linhLuc' && def.cost.amount > 0) {
      player.linhLuc -= def.cost.amount;
    }
    skillCds[skillId] = def.cooldown;
    lastCombatTime = performance.now();
    if (target) {
      player.dir = getDirFromVelocity(target.x - player.x, target.y - player.y);
    }

    if (def.castTime > 0) {
      castState = { def: def, target: target, timer: def.castTime, total: def.castTime };
      spawnCastGather(def);
    } else {
      releaseSkill(def, target);
    }
    // Đợt K2: chiêu có bộ khung tung chiêu riêng thì diễn ngay từ lúc vận
    // (hướng đã chốt về phía mục tiêu ở trên).
    startSkillCastAnim(def);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('combat_action'));
    }
  }

  /** Cập nhật chiêu đang vận mỗi khung; hết giờ vận thì phát chiêu. */
  function updateCast(dt) {
    if (skillCastAnim) {
      skillCastAnim.timer -= dt;
      if (skillCastAnim.timer <= 0) skillCastAnim = null;
    }
    if (!castState) return;
    castState.timer -= dt;
    if (castState.timer > 0) return;
    var cs = castState;
    castState = null;
    releaseSkill(cs.def, cs.target);
  }

  /**
   * Đợt K2: bắt đầu hoạt ảnh tung chiêu bằng khung thật của chiêu (nếu có
   * castAnim trong registry). Hàng atlas theo thứ tự dirs của gói khung;
   * player.dir (0 = nam ... 4 = bắc, DIR_VECTORS) đổi sang hàng atlas
   * [n, ne, e, se, s, sw, w, nw] bằng (12 − dir) mod 8. Thời lượng phủ
   * hết thời gian vận + nhịp thu chiêu, tối thiểu đủ một lượt 8 khung.
   */
  function startSkillCastAnim(def) {
    if (!def || !def.castAnim || !player) return;
    var ca = def.castAnim;
    var dur = Math.max((def.castTime || 0) + 0.45, (ca.framesPerDir || 8) / (ca.fps || 16));
    skillCastAnim = {
      def: def,
      timer: dur,
      duration: dur,
      row: (12 - (player.dir || 0)) % 8,
      frames: ca.framesPerDir || 8
    };
  }

  /**
   * Đợt K2 — Tương Sinh Liên Hoàn: bước chuỗi cho MỘT hành động tung đòn
   * (một lần tung chiêu hoặc một đòn thường). Toán thuần nằm ở skills.js
   * (lienHoanStep); ở đây chỉ đọc HH hiện tại và giữ trạng thái chuỗi.
   * Trả null khi HH < 0,8 (chuỗi gãy, đặt lại từ đầu).
   */
  function advanceLienHoan() {
    if (!skillsAPI || !player || !player.paths) return null;
    var hh = stateAPI ? stateAPI.harmonyRatio(player.paths) : skillsAPI.harmonyRatioOf(player.paths);
    var step = skillsAPI.lienHoanStep(lienHoanState, hh);
    if (!step.active) {
      if (lienHoanState.stacks > 0) lienHoanState = { elem: null, stacks: 0 };
      return null;
    }
    lienHoanState = { elem: step.elem, stacks: step.stacks };
    return step;
  }

  /** Phản hồi UI của Liên Hoàn: chữ nổi theo hệ vừa chuyển + vòng phù dưới chân. */
  function spawnLienHoanFeedback(step) {
    var shown = Math.min(step.stacks, skillsAPI.LIEN_HOAN.maxStacks);
    spawnFloatingText('Liên Hoàn ×' + shown, player.x, player.y - 100, fxLang(step.elem).glow);
    visualEffects.push({
      kind: 'runecircle', elem: step.elem, lang: fxLang(step.elem),
      x: player.x, y: player.y, timer: 0.8, duration: 0.8, radius: 42
    });
    if (step.stacks === 1 && typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast('Tương Sinh Liên Hoàn kích hoạt — đòn đánh tự chuyển hệ theo vòng tương sinh!');
    }
  }

  /**
   * Đợt K2: đòn hoàn thành một vòng Liên Hoàn (tầng 5, 10, ...) gây thêm
   * một lần sát thương hệ Ngũ Hành bằng 50% đòn chính lên mục tiêu chính
   * (hồ sơ 02 §5).
   */
  function applyLienHoanCycleBonus(def, target, mainDealt) {
    if (!target || target.hp <= 0 || !(mainDealt > 0) || !skillsAPI) return;
    var bonus = mainDealt * skillsAPI.LIEN_HOAN.cycleBonusRatio;
    monstersAPI.damageMonster(target, bonus, player);
    spawnDamageNumber(target.x, target.y - 58, Math.round(bonus), 'nguhanh', false);
    spawnReleaseBurst(target.x, target.y - 20, 'nguhanh', def && def.tier);
    if (target.hp <= 0) handleMonsterDeath(target);
  }

  /**
   * Đợt K2 — Luật ngắt vận chiêu (hồ sơ 52 §3): đang vận chiêu mà trúng
   * đòn NẶNG (>= ngưỡng INTERRUPT_HP_FRACTION của máu tối đa) thì chiêu
   * bị ngắt: mất lần tung, hoàn nửa linh lực đã trừ, hồi chiêu của chiêu
   * đó xóa sạch (tung lại được ngay), hiệu ứng tụ khí và khung tung chiêu
   * tan theo. Đòn nhẹ không ngắt. Trả true nếu vừa ngắt.
   */
  function tryInterruptCast(dealtToPlayer) {
    if (!castState || !player || !(dealtToPlayer > 0)) return false;
    var stats = stateAPI ? stateAPI.deriveStats(player.paths, player.equipment, undefined, player) : { hpMax: 100, linhLucMax: 20 };
    if (dealtToPlayer < INTERRUPT_HP_FRACTION * stats.hpMax) return false;
    var def = castState.def;
    castState = null;
    skillCastAnim = null;
    for (var i = visualEffects.length - 1; i >= 0; i--) {
      if (visualEffects[i].kind === 'gather' && visualEffects[i].skillId === def.id) {
        visualEffects.splice(i, 1);
      }
    }
    if (def.cost && def.cost.type === 'linhLuc' && def.cost.amount > 0) {
      player.linhLuc = Math.min(player.linhLuc + Math.floor(def.cost.amount / 2), stats.linhLucMax);
    }
    skillCds[def.id] = 0;
    spawnFloatingText('Bị ngắt!', player.x, player.y - 100, '#ff9d5c');
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showToast('Chiêu bị ngắt giữa chừng — hoàn nửa linh lực, tung lại được ngay.');
    }
    return true;
  }

  /**
   * Phát chiêu tại điểm phát (tay nhân vật): âm thanh theo chiêu, hiệu ứng
   * điểm phát (bùng sáng + vòng chấn động, mạnh dần theo bậc), rồi chuyển
   * giao theo delivery của chiêu: đạn truy đuổi / tức thì / (K2: diện, mưa).
   */
  function releaseSkill(def, target) {
    if (!player) return;
    var elem = skillsAPI ? skillsAPI.elementOf(def) : 'neutral';
    if (audioAPI) {
      if (def.sfx === 'leafCast' && audioAPI.playLeafCast) audioAPI.playLeafCast();
      else if (def.sfx === 'vineSnare' && audioAPI.playVineSnare) audioAPI.playVineSnare();
      else if (def.sfx === 'slash' && audioAPI.playSlash) audioAPI.playSlash();
    }
    spawnReleaseBurst(player.x, player.y - 30, elem, def.tier);

    var stats = stateAPI ? stateAPI.deriveStats(player.paths, player.equipment, undefined, player) : { attack: 10 };
    var baseRaw = 10 + (stats.attack - 10);
    var raw = baseRaw * (def.damage ? def.damage.ratio : 1) +
      (def.damage && def.damage.flat ? def.damage.flat : 0);

    // Đợt K2 — Tương Sinh Liên Hoàn: chuyển hệ + cộng uy lực MỘT LẦN cho
    // cả hành động tung chiêu này (đạn mang theo hệ đã chuyển tới đích;
    // chiêu diện áp một hệ cho cả vùng). Hệ số Hài Hòa đã nằm sẵn trong
    // stats.attack (deriveStats) nên số hiện trên bảng nhân vật và số
    // gây ra luôn là một.
    var conv = advanceLienHoan();
    if (conv) {
      elem = conv.elem;
      raw = raw * conv.mult;
      spawnLienHoanFeedback(conv);
    }
    var cycleBonus = !!(conv && conv.completedCycle);

    if (def.delivery === 'projectile') {
      if (!target || target.state === 'dead') return; // đích đã gục trong lúc vận: chiêu tan
      projectiles.push({
        kind: 'skill',
        skillId: def.id,
        x: player.x,
        y: player.y - 30,
        target: target,
        speed: def.projectileSpeed || 520,
        raw: raw,
        element: elem,
        status: def.status || null,
        cycleBonus: cycleBonus,
        trail: []
      });
    } else if (def.delivery === 'instant') {
      if (!target || target.state === 'dead') return;
      var dealtInstant = resolveSkillHit(def, target, raw, elem);
      if (cycleBonus) applyLienHoanCycleBonus(def, target, dealtInstant);
    } else if (def.delivery === 'area') {
      // Đợt K2: chiêu diện — mọi địch còn sống trong bán kính quanh mục
      // tiêu chính đều trúng cùng một đòn (cùng hệ, cùng uy lực).
      if (!target || target.state === 'dead') return;
      var radius = def.radius || 90;
      var victims = [];
      for (var vi = 0; vi < fieldMonsters.length; vi++) {
        var vm = fieldMonsters[vi];
        if (vm.state === 'dead' || vm.hp <= 0) continue;
        if (Math.hypot(vm.x - target.x, vm.y - target.y) <= radius) victims.push(vm);
      }
      if (victims.indexOf(target) < 0) victims.push(target);
      var dealtMain = 0;
      for (var vj = 0; vj < victims.length; vj++) {
        var dealtV = resolveSkillHit(def, victims[vj], raw, elem);
        if (victims[vj] === target) dealtMain = dealtV;
      }
      if (cycleBonus) applyLienHoanCycleBonus(def, target, dealtMain);
    } else if (def.delivery === 'self') {
      // Đợt ƯU TIÊN: chiêu tự buff của đường tu (Hộ Thể Linh Quang, Huyết
      // Khí Bùng Nổ, Bất Diệt Kim Thân) — ghi vào player.pathBuffs.
      if (def.buff) applyPathBuff(def.buff, def);
    }
    // delivery 'melee' đi qua kênh đánh tự động (executePlayerBasicAttack);
    // 'rain' vẫn để ngỏ cho các đợt nội dung sau trên cùng khung này.
  }

  /**
   * Giải quyết một đòn chiêu trúng mục tiêu: khung sát thương combat.js
   * (khắc hệ → giáp cong → bạo kích 5% như bản live), trạng thái kèm chiêu,
   * số sát thương bay và hiệu ứng trúng đích theo ngôn ngữ hình của hệ.
   */
  function resolveSkillHit(def, target, raw, elem) {
    var elemFac = combatAPI ? combatAPI.getElementFactor(elem, target.element) : 1.0;
    var dealt = combatAPI ? combatAPI.calcDamage(raw, elemFac, target.armor) : raw;
    var isCrit = combatAPI ? combatAPI.rollCrit(0.05) : false;
    if (isCrit) dealt *= (combatAPI ? combatAPI.CRIT_MULTIPLIER : 1.5);

    monstersAPI.damageMonster(target, dealt, player);
    spawnDamageNumber(target.x, target.y - 40, Math.round(dealt), elem === 'neutral' ? 'moc' : elem, isCrit);
    spawnImpactFx(target.x, target.y, elem, def);

    // Trạng thái kèm chiêu áp SAU damageMonster: hàm đó tự đặt choáng nhẹ
    // 0.2s + aggro, sẽ ghi đè mất thời gian trói của chiêu nếu áp trước
    // (bản live cũ áp trước nên trói 1,2s thực tế chỉ còn 0,2s — K1 sửa
    // đúng đặc tả chiêu, số sát thương/hao phí/hồi chiêu không đổi).
    // Đợt K2 mở đủ bốn họ trạng thái của khung: trói/choáng (đứng yên),
    // làm chậm (monsters.js tự giảm tốc), đốt (engine tự trừ máu theo nhịp).
    if (def.status && target.hp > 0) {
      var st = def.status;
      if (st.type === 'snare' || st.type === 'stun') {
        target.state = 'hit';
        target.hitStunTimer = Math.max(target.hitStunTimer || 0, st.duration);
      } else if (st.type === 'slow') {
        target.slowTimer = st.duration;
        target.slowRatio = st.ratio || 0.4;
      } else if (st.type === 'dot') {
        target.dotTimer = st.duration;
        target.dotDps = dealt * (st.ratio || 0.3) / st.duration;
        target.dotElem = elem;
        target.dotSource = player;
      }
    }

    if (target.hp <= 0) {
      handleMonsterDeath(target);
    }
    return dealt;
  }

  /* ==================================================================
   * ENGINE HIỆU ỨNG K1 (chuyển ngôn ngữ VFX của Vô Sắc, viết lại cho
   * ngũ hành): mọi hiệu ứng là CHUYỂN ĐỘNG SỐNG tính theo timer/duration,
   * không ảnh tĩnh. Nguyên thủy (primitives) dùng chung cho mọi chiêu:
   *   gather     — tụ linh khí xoáy vào điểm phát trong lúc vận chiêu
   *   burst      — bùng hạt sáng tại một điểm (điểm phát / trúng đích)
   *   ring       — vòng chấn động nở ra (ellipse nén theo phối cảnh đất)
   *   swirl      — vòng xoáy/trận xoay thật quanh một tâm
   *   runecircle — vòng phù văn mặt đất: 2 vòng + sao tương sinh xoay
   *   rain       — mưa đạn theo nhịp trong một bán kính
   *   streak     — vệt lướt theo quỹ đạo cong (triệu hồi/lướt)
   *   crescent   — vệt chém cong thon hai đầu quét theo hướng đòn
   *   ground_motif — hình mặt đất theo motif hệ (dây leo/lưỡi/giọt...)
   * Màu + motif lấy từ ngôn ngữ hình của hệ trong skills.js (ELEMENTS);
   * kích thước/cường độ phóng theo bậc qua tierScale.
   * ================================================================== */

  function fxLang(elem) {
    return skillsAPI ? skillsAPI.elementLang(elem) : { core: '#ffffff', glow: '#cccccc', deep: '#888888', motif: 'slash', trail: 'plain' };
  }

  function fxScale(tier) {
    return skillsAPI ? skillsAPI.tierScale(tier) : 1;
  }

  /** Tụ linh khí tại điểm phát trong lúc vận chiêu (xoáy vào + nhân sáng lớn dần). */
  function spawnCastGather(def) {
    var elem = skillsAPI ? skillsAPI.elementOf(def) : 'neutral';
    var lang = fxLang(elem);
    var parts = [];
    var n = 10;
    for (var i = 0; i < n; i++) {
      parts.push({ ang: (i / n) * Math.PI * 2, rad: 26 + (i % 3) * 5, speed: 5.2 + (i % 4) * 0.7, size: 1.8 + (i % 3) * 0.7 });
    }
    visualEffects.push({
      kind: 'gather', elem: elem, lang: lang, skillId: def.id,
      x: player.x, y: player.y - 30, followPlayer: true,
      timer: def.castTime, duration: Math.max(0.05, def.castTime),
      particles: parts
    });
  }

  /** Hiệu ứng tại điểm phát chiêu: bùng sáng + vòng chấn động, mạnh dần theo bậc. */
  function spawnReleaseBurst(x, y, elem, tier) {
    var s = fxScale(tier);
    var lang = fxLang(elem);
    var parts = [];
    // FX motif 2026-12-26: hạt mang góc xoay/spin để vẽ đúng hình motif hệ
    var n = Math.round((currentQuality === 'thap' ? 8 : 18) * s);
    for (var i = 0; i < n; i++) {
      var a = (i / n) * Math.PI * 2 + (i % 5) * 0.13;
      var sp = (60 + (i % 4) * 26) * s;
      parts.push({
        x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 14,
        size: (1.6 + (i % 3) * 0.8) * s, drag: 3.2, rot: a, spin: (i % 2 ? 7 : -7)
      });
    }
    visualEffects.push({
      kind: 'burst', elem: elem, lang: lang, x: x, y: y,
      timer: 0.34, duration: 0.34, particles: parts
    });
    visualEffects.push({ kind: 'flash', elem: elem, lang: lang, x: x, y: y, timer: 0.22, duration: 0.22, radius: 34 * s });
    visualEffects.push({
      kind: 'ring', elem: elem, lang: lang, x: x, y: y + 16,
      timer: 0.32, duration: 0.32, maxR: 36 * s, ground: true
    });
  }

  /** Hiệu ứng trúng đích: bùng hạt theo hệ + vòng nhỏ; chiêu trói thêm hình mặt đất. */
  function spawnImpactFx(x, yFeet, elem, def) {
    var tier = def ? def.tier : 1;
    var s = fxScale(tier);
    var lang = fxLang(elem);
    var parts = [];
    var n = Math.round((currentQuality === 'thap' ? 7 : 16) * s);
    for (var i = 0; i < n; i++) {
      var a = (i / n) * Math.PI * 2 + (i % 4) * 0.21;
      var sp = (46 + (i % 3) * 22) * s;
      parts.push({
        x: x, y: yFeet - 22, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 20,
        size: (1.5 + (i % 3) * 0.7) * s, drag: 3.6, rot: a, spin: (i % 2 ? -8 : 8)
      });
    }
    visualEffects.push({
      kind: 'burst', elem: elem, lang: lang, x: x, y: yFeet - 22,
      timer: 0.3, duration: 0.3, particles: parts
    });
    visualEffects.push({ kind: 'flash', elem: elem, lang: lang, x: x, y: yFeet - 22, timer: 0.2, duration: 0.2, radius: 30 * s });
    visualEffects.push({ kind: 'swirl', elem: elem, lang: lang, x: x, y: yFeet - 8, timer: 0.42, duration: 0.42, radius: 28 * s });
    visualEffects.push({
      kind: 'ring', elem: elem, lang: lang, x: x, y: yFeet,
      timer: 0.28, duration: 0.28, maxR: 26 * s, ground: true
    });
    if (def && def.effect === 'vine_snare') {
      visualEffects.push({
        kind: 'ground_motif', elem: elem, lang: lang, x: x, y: yFeet,
        timer: def.status ? def.status.duration : 1.2,
        duration: def.status ? def.status.duration : 1.2
      });
    }
  }

  /** Vệt chém cong thon hai đầu cho đòn thường (thay slash_crescent cũ). */
  function spawnSlashCrescent(x, y, targetX, targetY, elem, tier) {
    visualEffects.push({
      kind: 'crescent', elem: elem, lang: fxLang(elem),
      x: x, y: y, targetX: targetX, targetY: targetY,
      timer: 0.22, duration: 0.22, scale: fxScale(tier)
    });
  }

  /**
   * Đợt SWINGFIX: vệt kiếm của đòn thường — dải cung chạy dọc ĐÚNG quỹ đạo
   * lưỡi kiếm vừa quét trong nhịp vung (từ điểm lên gối W qua đường hướng
   * mặt tới điểm qua đòn F, tổng 140°), tâm tại điểm nắm đo thật của khung
   * gần nhất, bán kính bằng tầm với của lưỡi (~26px). Sinh tại pha ra đòn
   * cùng khoảnh khắc áp sát thương. Đang diễn khung chiêu riêng (Thái Cực)
   * thì không sinh — lúc đó thân không cầm kiếm theo lớp này.
   */
  function spawnSwordArc(elem) {
    if (skillCastAnim) return;
    var dirName = (lastGripWorld && lastGripWorld.dirName) || HH_GEN_DIRS[(player.dir || 0) % 8];
    var sw = HH_SWING[dirName];
    if (!sw) return;
    visualEffects.push({
      kind: 'sword_arc', elem: elem, lang: fxLang(elem),
      x: lastGripWorld ? lastGripWorld.x : player.x,
      y: lastGripWorld ? lastGripWorld.y : player.y - 40,
      a0: sw.face - 95 * sw.dir, sweep: 140 * sw.dir,
      timer: 0.17, duration: 0.17
    });
  }

  /**
   * Móc kiểm thử/trình diễn: sinh một nguyên thủy VFX bất kỳ tại một điểm.
   * Dùng bởi test/k1-playtest.js để nghiệm thu renderer; không gắn nội dung.
   */
  function debugSpawnVfx(kind, x, y, elem, tier) {
    var lang = fxLang(elem || 'neutral');
    var s = fxScale(tier || 1);
    var base = { kind: kind, elem: elem || 'neutral', lang: lang, x: x, y: y };
    if (kind === 'burst') {
      var parts = [];
      for (var i = 0; i < 14; i++) {
        var a = (i / 14) * Math.PI * 2;
        var sp = (60 + (i % 4) * 26) * s;
        parts.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 14, size: 2 * s, drag: 3.2 });
      }
      base.timer = 0.4; base.duration = 0.4; base.particles = parts;
    } else if (kind === 'ring') {
      base.timer = 0.5; base.duration = 0.5; base.maxR = 52 * s; base.ground = true;
    } else if (kind === 'swirl') {
      base.timer = 1.4; base.duration = 1.4; base.radius = 34 * s;
    } else if (kind === 'runecircle') {
      base.timer = 1.6; base.duration = 1.6; base.radius = 40 * s;
    } else if (kind === 'rain') {
      base.timer = 1.5; base.duration = 1.5; base.radius = 56 * s; base.drops = [];
    } else if (kind === 'streak') {
      base.timer = 0.9; base.duration = 0.9;
      base.x0 = x - 130 * s; base.y0 = y - 90; base.x1 = x + 40 * s; base.y1 = y - 6;
      base.cx = x - 40 * s; base.cy = y - 110;
    } else if (kind === 'crescent') {
      base.timer = 0.3; base.duration = 0.3; base.targetX = x + 60; base.targetY = y - 6; base.scale = s;
    } else if (kind === 'gather') {
      var gp = [];
      for (var g = 0; g < 10; g++) gp.push({ ang: (g / 10) * Math.PI * 2, rad: 27, speed: 5.4, size: 2 });
      base.timer = 1.2; base.duration = 1.2; base.particles = gp;
    } else if (kind === 'ground_motif') {
      base.timer = 1.4; base.duration = 1.4;
    } else {
      return false;
    }
    visualEffects.push(base);
    return true;
  }

  function getTargetLockMode() {
    try { return (getSettingsCached().targetLockMode || 'nearest'); } catch (e) { return 'nearest'; }
  }
  // Chọn quái theo kiểu khóa mục tiêu mềm (P2K): gần nhất / đang đánh mình / ít máu nhất
  function chooseTargetByMode(pool, maxRange) {
    if (!pool || !pool.length) return null;
    var mode = getTargetLockMode();
    var list = pool.slice();
    // Lọc trong tầm
    var inRange = [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || m.state === 'dead' || (typeof m.hp === 'number' && m.hp <= 0)) continue;
      var dist = Math.hypot(player.x - m.x, player.y - m.y);
      if (dist <= maxRange) inRange.push({ m: m, dist: dist });
    }
    if (inRange.length === 0) return null;
    if (mode === 'lowestHp') {
      var best = inRange[0];
      for (var j = 1; j < inRange.length; j++) {
        if ((inRange[j].m.hp || 0) < (best.m.hp || 0)) best = inRange[j];
      }
      return best.m;
    }
    if (mode === 'attacking') {
      var attackers = inRange.filter(function (o) { return o.m.state === 'attack' || o.m.state === 'aggro'; });
      var src = attackers.length ? attackers : inRange;
      var bestA = src[0];
      for (var k = 1; k < src.length; k++) {
        if (src[k].dist < bestA.dist) bestA = src[k];
      }
      return bestA.m;
    }
    // mặc định: gần nhất
    var bestN = inRange[0];
    for (var n = 1; n < inRange.length; n++) {
      if (inRange[n].dist < bestN.dist) bestN = inRange[n];
    }
    return bestN.m;
  }
  function getSkillTarget(maxRange) {
    if (targetMonster && targetMonster.state !== 'dead') {
      var d = Math.hypot(player.x - targetMonster.x, player.y - targetMonster.y);
      if (d <= maxRange) return targetMonster;
    }
    var candidates = [];
    for (var i = 0; i < fieldMonsters.length; i++) {
      var m = fieldMonsters[i];
      if (m.state === 'dead') continue;
      candidates.push(m);
    }
    return chooseTargetByMode(candidates, maxRange);
  }

  function start() {
    if (isRunning) return;
    isRunning = true;
    if (pendingSwordToast) {
      pendingSwordToast = false;
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Nhận được: Kiếm Đệ Tử');
      }
    }
    lastFrameTime = performance.now();
    requestAnimationFrame(gameLoop);
    // Note 8: nạp cờ chất lượng độc lập với hệ âm thanh
    if (stateAPI) {
      var qSettings = stateAPI.loadSettings();
      if (qSettings) {
        setQuality(qSettings.quality || 'cao');
        if (qSettings.zoom !== undefined) userZoom = qSettings.zoom;
        else if (qSettings.display && qSettings.display.zoom !== undefined) userZoom = qSettings.display.zoom;
        resizeCanvas();
      }
    }
    if (audioAPI) {
      var settings = stateAPI ? stateAPI.loadSettings() : null;
      if (settings) {
        audioAPI.setMusicVolume(settings.musicVol);
        audioAPI.setSfxVolume(settings.sfxVol);
        setQuality(settings.quality || 'cao'); // Note 8: nạp cờ chất lượng đã lưu
      }
      // Đợt 3 (Note 3B): nhạc theo map + âm thanh môi trường do GameMusic đảm nhiệm
      // (thay vòng nhạc đơn của audio.js: có theme riêng từng map + lớp chiến đấu).
      if (typeof window !== 'undefined' && window.GameMusic) {
        window.GameMusic.unlock();
        if (settings) {
          window.GameMusic.setMusicVolume(settings.musicVol);
          window.GameMusic.setAmbienceVolume(settings.ambVol != null ? settings.ambVol : 0.6);
          window.GameMusic.setMuted(!!settings.muted);
        }
        window.GameMusic.setMap(currentMapId);
      }
      // Đợt 3 (Note 3A): nạp bản kê lồng tiếng
      if (typeof window !== 'undefined' && window.GameVoice) {
        window.GameVoice.load();
        if (settings) {
          window.GameVoice.setVolume(settings.voiceVol != null ? settings.voiceVol : 0.9);
          window.GameVoice.setEnabled(settings.voiceEnabled !== false);
          window.GameVoice.setMuted(!!settings.muted);
        }
      }
    }
  }

  function stop() {
    isRunning = false;
    if (audioAPI) audioAPI.stopMusic();
  }

  function gameLoop(currentTime) {
    if (!isRunning) return;
    // Đợt 6 (mục 15, hồ sơ 25): giới hạn 30 FPS khi người chơi chọn tiết kiệm pin
    if (Number(getSettingsCached().fpsLimit) === 30 && lastFrameTime && (currentTime - lastFrameTime) < 31) {
      requestAnimationFrame(gameLoop);
      return;
    }
    var dt = (currentTime - lastFrameTime) / 1000;
    if (dt > 0.1) dt = 0.1;
    if (dt <= 0) dt = 0.016;
    lastFrameTime = currentTime;
    // P2K: chất lượng 'Tự động' — đo FPS thật trong vòng lặp, tự hạ khi máy yếu
    try {
      var _qSet = getSettingsCached().quality;
      if (_qSet === 'tu_dong') {
        var _fps = 1 / dt;
        var _tq = 'cao';
        if (_fps < 30) _tq = 'thap';
        else if (_fps < 48) _tq = 'trung';
        setQuality(_tq);
      } else {
        setQuality(_qSet || 'cao');
      }
    } catch (e) { /* bỏ qua */ }

    update(dt);
    // Đợt P2B: đồng hồ hồn/trọng thương/điểm tử chạy cả khi hp = 0 (update
    // return sớm lúc gục), nên tick riêng ở đây thay vì trong update.
    p2bTick();
    // Đợt P2I: đồng hồ thật của thương nhân lưu động / chợ đêm NPC (báo mập mờ).
    if (typeof window !== 'undefined' && window.GameP2I && window.GameP2I.tick) window.GameP2I.tick();

    // Đợt 3 (Note 3B): lớp nhạc chiến đấu bật/tắt theo trạng thái giao tranh
    if (typeof window !== 'undefined' && window.GameMusic) {
      var combatNow = !!targetMonster;
      if (!combatNow) {
        for (var ci = 0; ci < fieldMonsters.length; ci++) {
          var cs = fieldMonsters[ci].state;
          if (cs === 'aggro' || cs === 'attack') { combatNow = true; break; }
        }
      }
      if (combatNow !== lastCombatState) {
        lastCombatState = combatNow;
        window.GameMusic.setCombat(combatNow);
      }
    }

    render();

    requestAnimationFrame(gameLoop);
  }

  function update(dt) {
    if (!player || !mapData) return;
    // Đợt N2: thú đi cùng (hảo cảm/hồi máu/lột xác) + gom đồ khi vắng (một
    // lần mỗi lần mở game) + bám đuổi + tự ra chiêu.
    if (typeof window !== 'undefined' && window.GameLinhThu) {
      var n2InCombat = (typeof lastCombatTime !== 'undefined') && ((performance.now() - lastCombatTime) < 5000);
      window.GameLinhThu.update(player, dt, { nowMs: Date.now(), inCombat: n2InCombat });
      if (!n2AwayGatherDone) {
        n2AwayGatherDone = true;
        var n2Gather = window.GameLinhThu.collectAwayGather(player, Date.now());
        if (n2Gather && n2Gather.added > 0 && typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Linh thú ở nhà đã gom ' + n2Gather.added + ' vật phẩm — nhận trong Bảng Linh Thú.');
        }
      }
    }
    updatePetVisual(dt);
    updatePetCombat(dt);
    // Đợt 6 (mục 15, hồ sơ 29): thống kê thời gian chơi
    if (!player.stats) player.stats = { playSec: 0, kills: 0, bossKills: 0, harvests: 0, refines: 0 };
    player.stats.playSec = (player.stats.playSec || 0) + dt;

    // Đợt M2: ngày phàm nhân + hao Hộ Muội + đợt oán linh + vận vòng + thiền.
    modauTick(dt);
    // Đợt M2: Linh Nhi đi theo sau người chơi (miếu/Tây Lương, trước cổng).
    updateLinhNhiFollower(dt);
    // Đợt LINHNHI-MOVE: Linh Nhi tuần tra quanh sân miếu khi không đi theo.
    updateLinhNhiPatrol(dt);

    // Đợt V1 chặng 0: đồng hồ nhịp vùng chạy theo dt (đồng bộ mọi cơ chế vùng
    // chặng 1–5 + nhịp chiêu boss Hỏa ở chặng 3).
    updateZoneClock(dt);
    // Đợt V1 chặng 1: cơ chế độc sương Rừng Độc (tích tầng, tick trừ máu,
    // duy trì chỉ thị hình ảnh trũng sương).
    updatePoison(dt);
    // Đợt V1 chặng 2: cơ chế băng Hồ Băng (ô nứt theo thời gian đứng, duy
    // trì chỉ thị hình ảnh mặt băng + ô nứt; trượt quán tính xử lý trong
    // khối di chuyển bên dưới qua slideVel/computeSlideVelocity).
    updateIce(dt);
    // Đợt V1 chặng 3: cơ chế dung nham Mỏ Lửa (họng phun theo nhịp chung
    // 8 giây với boss Hỏa: báo trước 2 giây rồi phun, duy trì chỉ thị
    // hình ảnh họng phun theo pha nhịp).
    updateLava(dt);
    // Đợt V1 chặng 4: bão cát theo chu kỳ (lớp phủ giảm tầm nhìn + hệ số gió
    // trong khối di chuyển) và cát lún (chậm dần theo thời gian đứng, hồi
    // dần khi ra khỏi ô) — Hoang Mạc.
    updateSandStorm(dt);
    updateQuicksand(dt);
    // Đợt V1 chặng 5: cơ chế Kiếm Vũ theo chu kỳ và Kiếm Khí Quét qua lối đi — Kiếm Trủng.
    updateSwordRain(dt);
    updateSwordSweep(dt);

    if (screenShakeTimer > 0) {
      screenShakeTimer -= dt;
      if (screenShakeTimer <= 0) {
        screenShakeTimer = 0;
        screenShakeIntensity = 0;
      }
    }

    var now = performance.now();

    // Cập nhật hiệu ứng chuyển map fade
    if (mapFade.dir !== 0) {
      mapFade.alpha += mapFade.dir * dt * 4.0;
      if (mapFade.dir === 1 && mapFade.alpha >= 1) {
        mapFade.alpha = 1;
        mapFade.dir = -1;
        if (mapFade.callback) {
          mapFade.callback();
          mapFade.callback = null;
        }
      } else if (mapFade.dir === -1 && mapFade.alpha <= 0) {
        mapFade.alpha = 0;
        mapFade.dir = 0;
        // Fade xong: chạy yêu cầu chuyển map đã xếp hàng trong lúc fade (nếu có)
        if (pendingMapSwitch) {
          var pendingSwitch = pendingMapSwitch;
          pendingMapSwitch = null;
          switchMap(pendingSwitch.id, pendingSwitch.spawn);
        }
      }
    }

    // Nếu người chơi đã gục ngã (HP = 0)
    if (player.hp <= 0) {
      currentPath = [];
      targetMonster = null;
      castState = null; // gục ngã = ngắt chiêu đang vận (K1: ngắt khi gục/đổi map)
      skillCastAnim = null; // Đợt K2: khung tung chiêu + chuỗi Liên Hoàn cũng gãy khi gục
      basicSwing = null; // Đợt SWINGFIX: gục ngã = nhịp vung gãy, đòn chưa phát thì mất
      combatAnim = null; swordDrawn = false; // Đợt COMBAT-RIG: gục ngã = gãy dải combat, kiếm về bao
      lienHoanState = { elem: null, stacks: 0 };
      return;
    }

    // Cập nhật hồi chiêu kỹ năng người chơi (theo id chiêu trong registry)
    if (basicAttackCd > 0) basicAttackCd = Math.max(0, basicAttackCd - dt);
    for (var cdId in skillCds) {
      if (skillCds[cdId] > 0) skillCds[cdId] = Math.max(0, skillCds[cdId] - dt);
    }
    // Cập nhật chiêu đang vận (hết giờ vận -> phát chiêu tại điểm phát)
    updateCast(dt);
    // Cập nhật nhịp vung đòn thường (tới pha ra đòn -> phát đúng một đòn)
    updateBasicSwing(dt);
    // Đợt COMBAT-RIG: cập nhật dải combat + thu kiếm khi yên quá lâu
    updateCombatAnim(dt);
    // Đợt CHOPWOOD: nhát chặt tới khoảnh khắc trúng -> rung cây + vụn gỗ + nhận củi
    updateChopSwing();

    // Cập nhật hiệu ứng khống chế lên người chơi (Trói chân / Làm chậm)
    var canMove = true;
    if (playerSnareTimer > 0) {
      playerSnareTimer = Math.max(0, playerSnareTimer - dt);
      canMove = false;
    }
    // Đợt M2: khóa điều khiển 3 giây khi vận vòng tương sinh lần đầu (§6.3).
    if (modauControlLock > 0) {
      modauControlLock = Math.max(0, modauControlLock - dt);
      canMove = false;
    }
    var currentSpeed = SPEED;
    if (playerSlowTimer > 0) {
      playerSlowTimer = Math.max(0, playerSlowTimer - dt);
      currentSpeed = SPEED * (1.0 - playerSlowRatio);
    }
    // Đợt V1 chặng 4: bão cát Hoang Mạc — hệ số tốc độ gió trong khối di
    // chuyển (PROVISIONAL 30%; 0 khi yên bão hoặc map không có bão). Không
    // đổi logic di chuyển/dẫn đường, chỉ nhân tốc độ.
    currentSpeed = currentSpeed * (1.0 - sandStormWindSlowRatio());
    // Đợt N2: cưỡi thú ngoài trận tăng tốc (hệ số PROVISIONAL trong
    // GameLinhThu.rideSpeedFactor); quái đã aggro thì tạm dừng bonus. Nhân
    // vào currentSpeed chung nên phím/joystick/đường click A*/mũ trượt băng
    // cùng nhanh lên — hợp đồng trượt băng V1 và logic bám điểm mốc của
    // đường click giữ nguyên.
    var n2RideApi = (typeof window !== 'undefined') ? window.GameLinhThu : null;
    if (n2RideApi) currentSpeed = currentSpeed * n2RideApi.rideSpeedFactor(isPetRidingActive(), anyMonsterAggro());

    // ĐỢT P2A: tick thiền/thổ nạp + mở kinh mạch (hồ sơ 45 §3/§4/§7).
    // Đặt TRƯỚC khối hồi phục để quyết định đứng dậy và tốc độ hồi của khung này.
    var ttTickApi = getThienTuAPI();
    if (ttTickApi && player) {
      ttTickApi.ensureState(player);
      thienTuMeridianTick += dt;
      if (thienTuMeridianTick >= 0.5) {
        thienTuMeridianTick = 0;
        var openedM = ttTickApi.checkMeridians(player);
        for (var om = 0; om < openedM.length; om++) {
          spawnFloatingText('Thông ' + openedM[om].label + '!', player.x, player.y - 60, '#a8e6ff');
          if (typeof window !== 'undefined' && window.GameUI && window.GameUI.showToast) {
            window.GameUI.showToast('Kinh mạch khai thông: ' + openedM[om].label + ' (+' +
              ttTickApi.P2A_CONST.MERIDIAN_LINH_LUC_MAX + ' linh lực tối đa)');
          }
        }
        if (openedM.length > 0 && stateAPI) {
          // savePlayer tính lại linhLucMax (deriveStats đã cộng bonus kinh mạch)
          stateAPI.savePlayer(player);
          if (typeof window !== 'undefined' && window.GameUI && window.GameUI.refreshHUD) {
            window.GameUI.refreshHUD();
          }
        }
      }

      if (meditation) {
        // Tự đứng dậy: mất máu (quái đánh/hazard) hoặc quái đã aggro.
        if (player.hp < meditation.lastHp - 0.001) {
          stopMeditation('damage');
        } else if (anyMonsterAggro()) {
          stopMeditation('combat');
        } else {
          meditation.lastHp = player.hp;
          var medRate = ttTickApi.tuRatePerMin(player, currentMapId, meditation.atLinhNhan);
          // Đợt ƯU TIÊN (sửa buff 2026-11-23): thiền trong khu phong của
          // mình thì tốc độ thổ nạp ×(1 + PEAK_MEDITATE_BUFF) (+25%, số tạm,
          // chờ Bui chốt). Ngoài khu phong hệ số 1 — luật P2A giữ nguyên.
          // Tính lại mỗi khung (vị trí không đổi khi thiền, nhưng phong có
          // thể lập/giải tán giữa chừng); tu vi vẫn cộng từng điểm 1 qua
          // grantThoNap như cũ (chịu trần mốc T1, không chịu bể ngày 65).
          var medPeakMult = peakMeditateMult();
          meditation.peakBuff = medPeakMult > 1;
          var medPerMin = medRate.perMin * medPeakMult;
          if (medPerMin > 0) {
            meditation.tuAccum += (medPerMin / 60) * dt;
            while (meditation.tuAccum >= 1) {
              meditation.tuAccum -= 1;
              var gainedMed = ttTickApi.grantThoNap(player, medRate.elem, 1);
              if (gainedMed > 0) {
                spawnFloatingText('+' + gainedMed + ' tu vi ' + ttTickApi.ELEM_NAMES[medRate.elem] +
                  ' — thổ nạp tại ' + (meditation.landName || 'đây') + (meditation.peakBuff ? ' (+25% khu phong)' : ''),
                  player.x, player.y - 45, MEDITATE_ELEM_COLORS[medRate.elem] || '#55d882');
                if (stateAPI) stateAPI.savePlayer(player);
              } else {
                // Trần mốc (T1) đã kịch: không dồn, chờ đột phá
                meditation.tuAccum = 0;
              }
            }
          } else {
            meditation.tuAccum = 0;
          }
          // Tẩu hỏa: chỉ đất khác hệ + tier dày (nhánh đan độc bị chặn — báo cáo P2A)
          if (meditation.risky && (now - meditation.startedAt) >= ttTickApi.P2A_CONST.THOA_HOA_WARN_SEC * 1000) {
            var thoaHoaRes = ttTickApi.applyThoaHoa(player, Date.now());
            if (thoaHoaRes && thoaHoaRes.ok) {
              spawnFloatingText('Tẩu hỏa! -' + thoaHoaRes.lost + ' tu vi ' + thoaHoaRes.elemName,
                player.x, player.y - 55, '#ff8a8a');
              if (stateAPI) stateAPI.savePlayer(player);
            }
            stopMeditation('thoahua');
          }
        }
      }
    }

    // Cập nhật hồi phục khí huyết và linh lực theo giây (Brief §5)
    // Đợt P2A: cộng hồi linh lực từ kinh mạch đã thông + nhân tốc độ thiền +
    // giảm khi đang mệt sau tẩu hỏa. Base 2,0/0,4 giữ nguyên khi không thiền.
    var ttRegenApi = getThienTuAPI();
    var ttMedMult = (meditation && ttRegenApi) ? ttRegenApi.P2A_CONST.MEDITATE_REGEN_MULT : 1;
    var ttMeridianRegen = (ttRegenApi && player) ? ttRegenApi.meridianRegenPerSec(player) : 0;
    var ttFatigueMult = (ttRegenApi && player) ? ttRegenApi.regenFatigueMultiplier(player, Date.now()) : 1;
    var inCombat = (now - lastCombatTime) < 5000;
    if (!inCombat) {
      // Đợt V1 chặng 1: đang trúng độc thì hồi máu chậm lại theo tầng độc
      // (PROVISIONAL: 10%/tầng — xem khối V1 chặng 1 ở đầu tệp).
      player.hp = Math.min(player.hpMax, player.hp + 1.5 * dt * poisonRegenMultiplier(player));
      player.linhLuc = Math.min(player.linhLucMax, player.linhLuc + (2.0 * ttMedMult + ttMeridianRegen) * ttFatigueMult * dt);
    } else {
      player.linhLuc = Math.min(player.linhLucMax, player.linhLuc + (0.4 + ttMeridianRegen) * ttFatigueMult * dt);
    }

    // Đợt LINHME: Cập nhật hồi phục liên tục theo giờ từ thức ăn (Food Buff Tick)
    var foodBuffMod = (typeof window !== 'undefined') ? window.GameFoodBuff : null;
    if (!foodBuffMod && typeof require === 'function') {
      try { foodBuffMod = require('./food-buff.js'); } catch (e) { foodBuffMod = null; }
    }
    if (foodBuffMod && player && player.foodBuff) {
      var tickRes = foodBuffMod.updateBuffTick(player, Date.now());
      if (tickRes && tickRes.ticked && typeof window !== 'undefined' && window.GameUI && window.GameUI.refreshHUD) {
        window.GameUI.refreshHUD();
      }
    }

    // Cập nhật Chuỗi Săn (Hunt Chain: 20s đếm lùi)
    if (player.huntChain && player.huntChain.timer > 0) {
      player.huntChain.timer -= dt;
      if (player.huntChain.timer <= 0) {
        if (stateAPI) stateAPI.breakHuntChain(player);
      }
    }

    // Di chuyển người chơi (WASD hoặc Click A*)
    var moved = false;
    var vx = 0;
    var vy = 0;
    // Đợt V1 chặng 2: trượt băng — chỉ có quán tính khi đang đứng trên mặt
    // băng (ice_sheet của map hiện tại). Trên đất thường giữ nguyên hành vi
    // cũ (dừng ngay khi thả phím), slideVel về 0. Bị trói thì đứng yên,
    // không trượt.
    var onIceNow = canMove && isPlayerOnIce(player);
    var slidingOnly = false; // đang trượt quán tính mà không còn điều khiển
    if (!canMove) {
      slideVel.x = 0;
      slideVel.y = 0;
      groundVel.x = 0;
      groundVel.y = 0;
    }

    // Đợt P2A: đang ngồi thiền, mọi ý định di chuyển = tự đứng dậy (rồi khung
    // sau đi bình thường); cả khối di chuyển bị khóa trong lúc còn thiền.
    if (meditation && canMove) {
      if (keysDown.up || keysDown.down || keysDown.left || keysDown.right ||
          joystickVector.x !== 0 || joystickVector.y !== 0) {
        stopMeditation('move');
      }
    }
    var meditationLock = !!meditation;

    if (canMove && !meditationLock) {
      if (keysDown.up) vy -= 1;
      if (keysDown.down) vy += 1;
      if (keysDown.left) vx -= 1;
      if (keysDown.right) vx += 1;
      if (joystickVector.x !== 0 || joystickVector.y !== 0) {
        vx += joystickVector.x;
        vy += joystickVector.y;
      }

      if (vx !== 0 || vy !== 0) {
        var len = Math.hypot(vx, vy);
        // SMOOTHMOVE 2026-12-26: giữ độ lớn analog của joystick (nghiêng
        // nhẹ đi chậm, phím bấm vẫn đủ tốc độ vì len >= 1); vector điều
        // khiển được nội suy mũ vào smoothMoveVec. Vận tốc thật vẫn do
        // MV1 groundVel/slideVel lái (đã mượt sẵn ở deploy) — không chồng
        // thêm một lớp làm mượt lên di chuyển kẻo ì điều khiển.
        var mag = Math.min(1, len);
        vx = vx / len * mag;
        vy = vy / len * mag;
        var blend = 1 - Math.exp(-Math.max(0, dt) * 18);
        if (smoothMoveVec.x === 0 && smoothMoveVec.y === 0) {
          smoothMoveVec.x = vx;
          smoothMoveVec.y = vy;
        } else {
          smoothMoveVec.x += (vx - smoothMoveVec.x) * blend;
          smoothMoveVec.y += (vy - smoothMoveVec.y) * blend;
        }

        if (onIceNow) {
          // Trên băng: vận tốc tiến dần tới hướng điều khiển (gia tốc
          // ICE_ACCEL), không đặt ngay như đất thường.
          groundVel.x = 0;
          groundVel.y = 0;
          var sv = computeSlideVelocity(dt, vx, vy, true, currentSpeed);
          slideVel.x = sv.x;
          slideVel.y = sv.y;
          if (Math.hypot(slideVel.x, slideVel.y) > 0) {
            var slideX = player.x + slideVel.x * dt;
            var slideY = player.y + slideVel.y * dt;
            if (mapData.isWalkable(slideX, player.y)) {
              player.x = slideX;
              moved = true;
            } else {
              slideVel.x = 0; // trượt đụng tường: dừng thành phần ngang
            }
            if (mapData.isWalkable(player.x, slideY)) {
              player.y = slideY;
              moved = true;
            } else {
              slideVel.y = 0; // trượt đụng tường: dừng thành phần dọc
            }
            // Đợt GRIPFIX2: vận tốc có thể về (0,0) khi cả hai thành phần
            // đều đụng tường (bước dài 0 vẫn đặt moved) — getDirFromVelocity
            // của (0,0) trả về đông nên mặt bị lật sang đông khi đẩy tường;
            // vận tốc bằng 0 thì mặt theo phím như nhánh kẹt tường.
            if (moved && Math.hypot(slideVel.x, slideVel.y) > 0) player.dir = getDirFromVelocity(slideVel.x, slideVel.y);
            else player.dir = getDirFromVelocity(vx, vy); // kẹt tường: mặt vẫn theo phím
          }
        } else {
          // MV1: đất thường dùng vận tốc mượt (tăng tốc/giảm tốc theo hàm mũ),
          // không đặt ngay như trước; slideVel về 0, tốc độ tối đa giữ nguyên.
          slideVel.x = 0;
          slideVel.y = 0;
          var gv = computeGroundVelocity(dt, vx, vy, currentSpeed);
          groundVel.x = gv.x;
          groundVel.y = gv.y;
          var gStepX = player.x + groundVel.x * dt;
          var gStepY = player.y + groundVel.y * dt;
          if (mapData.isWalkable(gStepX, player.y)) {
            player.x = gStepX;
            moved = true;
          } else {
            groundVel.x = 0; // đụng tường: dừng thành phần ngang
          }
          if (mapData.isWalkable(player.x, gStepY)) {
            player.y = gStepY;
            moved = true;
          } else {
            groundVel.y = 0; // đụng tường: dừng thành phần dọc
          }
          // Đợt GRIPFIX2: như nhánh trượt băng — vận tốc về (0,0) khi kẹt
          // tường thì mặt theo phím, không lật sang đông.
          if (moved && Math.hypot(groundVel.x, groundVel.y) > 0) player.dir = getDirFromVelocity(groundVel.x, groundVel.y);
          else player.dir = getDirFromVelocity(vx, vy); // kẹt tường: mặt vẫn theo phím
        }
        currentPath = [];
        pendingInteraction = null;
        targetMonster = null;
        if (autoPath.active) cancelAutoPath(true);
        if (travelState.active) cancelTravel();
      } else if (currentPath.length > 0) {
        smoothMoveVec.x = 0;
        smoothMoveVec.y = 0;
        // Đường đi tự động (click A*/dẫn đường): giữ nguyên đi chính xác
        // từng điểm mốc, không áp quán tính — slideVel và groundVel về 0.
        slideVel.x = 0;
        slideVel.y = 0;
        groundVel.x = 0;
        groundVel.y = 0;
        var targetWP = currentPath[0];
        var dwx = targetWP.x - player.x;
        var dwy = targetWP.y - player.y;
        var dist = Math.hypot(dwx, dwy);

        var moveDist = currentSpeed * dt;
        if (dist <= moveDist) {
          player.x = targetWP.x;
          player.y = targetWP.y;
          currentPath.shift();
          if (currentPath.length === 0) {
            if (pendingInteraction && pendingInteraction.onArrive) {
              pendingInteraction.onArrive();
              pendingInteraction = null;
            }
          }
        } else {
          var nvx = dwx / dist;
          var nvy = dwy / dist;
          player.x += nvx * moveDist;
          player.y += nvy * moveDist;
          player.dir = getDirFromVelocity(nvx, nvy);
        }
        moved = true;
      } else if (onIceNow) {
        // Không điều khiển, không đường đi: trượt tiếp theo quán tính rồi
        // dừng hẳn (đi hết đà mới dừng — hồ sơ 01 §2).
        var sv2 = computeSlideVelocity(dt, 0, 0, true, currentSpeed);
        slideVel.x = sv2.x;
        slideVel.y = sv2.y;
        if (Math.hypot(slideVel.x, slideVel.y) > 1) {
          var slideX2 = player.x + slideVel.x * dt;
          var slideY2 = player.y + slideVel.y * dt;
          if (mapData.isWalkable(slideX2, player.y)) {
            player.x = slideX2;
            moved = true;
          } else {
            slideVel.x = 0;
          }
          if (mapData.isWalkable(player.x, slideY2)) {
            player.y = slideY2;
            moved = true;
          } else {
            slideVel.y = 0;
          }
          // Đợt GRIPFIX2: trượt quán tính đụng tường về vận tốc 0 thì giữ
          // nguyên hướng mặt, không lật sang đông.
          if (moved && Math.hypot(slideVel.x, slideVel.y) > 0) {
            player.dir = getDirFromVelocity(slideVel.x, slideVel.y);
            slidingOnly = true; // trượt không bước: không phát tiếng bước chân
          }
        } else {
          slideVel.x = 0;
          slideVel.y = 0;
        }
      } else {
        // MV1: không điều khiển, không đường đi, không trên băng: trượt nốt
        // đà đất thường rồi dừng hẳn (dừng mềm trong ~0.15s, không khựng).
        slideVel.x = 0;
        slideVel.y = 0;
        var gv2 = computeGroundVelocity(dt, 0, 0, currentSpeed);
        groundVel.x = gv2.x;
        groundVel.y = gv2.y;
        if (Math.hypot(groundVel.x, groundVel.y) > 0) {
          var gSlideX = player.x + groundVel.x * dt;
          var gSlideY = player.y + groundVel.y * dt;
          if (mapData.isWalkable(gSlideX, player.y)) {
            player.x = gSlideX;
            moved = true;
          } else {
            groundVel.x = 0;
          }
          if (mapData.isWalkable(player.x, gSlideY)) {
            player.y = gSlideY;
            moved = true;
          } else {
            groundVel.y = 0;
          }
          // Đợt GRIPFIX2: trượt đà đụng tường về vận tốc 0 thì giữ nguyên
          // hướng mặt, không lật sang đông.
          if (moved && Math.hypot(groundVel.x, groundVel.y) > 0) player.dir = getDirFromVelocity(groundVel.x, groundVel.y);
        }
      }
    }

    if (vx === 0 && vy === 0) {
      smoothMoveVec.x = 0;
      smoothMoveVec.y = 0;
    }
    playerMoving = moved;
    if (moved) walkAnimTime += dt;
    // Đợt 3 (Note 6): cộng quãng đường THẬT đã đi vào bộ tích lũy pha (teleport không tính)
    if (lastPX === null) { lastPX = player.x; lastPY = player.y; }
    if (moved) {
      walkDist += Math.hypot(player.x - lastPX, player.y - lastPY);
      // SMOOTHMOVE: hướng nhìn liên tục bám theo hướng đi thật
      updateSmoothHeading(player.x - lastPX, player.y - lastPY, dt);
    } else {
      var faceVec = DIR_VECTORS[(player.dir || 0) % 8];
      updateSmoothHeading(faceVec.x, faceVec.y, dt);
    }
    lastPX = player.x;
    lastPY = player.y;

    if (moved) {
      if (slidingOnly) {
        // Đang trượt quán tính: tiếng trượt theo nhịp, không tiếng bước chân.
        iceSlideSoundTimer -= dt;
        if (iceSlideSoundTimer <= 0) {
          iceSlideSoundTimer = ICE_SLIDE_SOUND_INTERVAL;
          if (audioAPI && audioAPI.playIceSlide) audioAPI.playIceSlide();
        }
      } else {
        stepSoundAccumulator += dt;
        if (stepSoundAccumulator >= 0.32) {
          stepSoundAccumulator = 0;
          if (audioAPI) audioAPI.playStep();
        }
      }
    } else {
      stepSoundAccumulator = 0.28;
      iceSlideSoundTimer = 0;
    }

    // Tự động đánh cơ bản khi đã chọn mục tiêu quái
    if (targetMonster) {
      if (targetMonster.state === 'dead' || targetMonster.hp <= 0) {
        targetMonster = null;
      } else {
        var distM = Math.hypot(player.x - targetMonster.x, player.y - targetMonster.y);
        if (distM <= 55) {
          currentPath = [];
          player.dir = getDirFromVelocity(targetMonster.x - player.x, targetMonster.y - player.y);

          if (basicAttackCd <= 0) {
            var basicDef = skillsAPI ? skillsAPI.getSkill('basic') : null;
            basicAttackCd = basicDef ? basicDef.cooldown : 0.45;
            executePlayerBasicAttack(targetMonster);
          }
        } else if (!playerMoving && currentPath.length === 0) {
          // Tự động bước tới trong tầm đánh
          triggerPathTo(targetMonster.x, targetMonster.y, null);
        }
      }
    }

    // Mở khóa cổng sau khi tới nơi: cần qua thời gian ân hạn VÀ (đã đứng ngoài
    // mọi vùng cổng ít nhất một khung hình — đang đi xuyên qua vùng cổng thì giữ
    // khóa, nên giữ nguyên hướng đi qua cổng không bao giờ bị trả về).
    // GUIDEFIX: thêm nhánh mở khóa khi người chơi ĐÃ DỪNG HẲN trong vùng cổng
    // (không còn đường đi, không di chuyển). Điểm rơi của Đài Truyền Tống chỉ
    // cách cổng về Tông Môn 32-82px: người chơi đi theo dẫn đường vào thẳng
    // vùng cổng trong chưa đầy 1,6 giây ân hạn rồi đứng tại tâm cổng — theo
    // điều kiện cũ, khóa không bao giờ mở vì nhân vật không hề ra khỏi vùng
    // cổng, kẹt vĩnh viễn ngay trong cổng. Người còn đang đi xuyên qua (còn
    // đường đi/đang di chuyển) vẫn bị giữ khóa như cũ nên chống nảy còn nguyên.
    if (!portalsArmed) {
      var insideAnyExit = false;
      for (var gi = 0; gi < mapData.exits.length; gi++) {
        var gr = mapData.exits[gi].rect;
        if (player.x >= gr.x && player.x <= gr.x + gr.w &&
            player.y >= gr.y && player.y <= gr.y + gr.h) { insideAnyExit = true; break; }
      }
      var stoppedInsideExit = insideAnyExit && !playerMoving && currentPath.length === 0;
      if ((!insideAnyExit || stoppedInsideExit) && performance.now() >= portalRearmAt) portalsArmed = true;
    }

    // Kiểm tra các vùng thoát (Portals)
    for (var i = 0; i < mapData.exits.length; i++) {
      var ex = mapData.exits[i];
      var r = ex.rect;
      if (player.x >= r.x && player.x <= r.x + r.w &&
          player.y >= r.y && player.y <= r.y + r.h) {
        if (ex.targetMap) {
          // Lối chuyển map thật (đang khóa sau khi vừa tới nơi thì bỏ qua)
          if (portalsArmed) {
            switchMap(ex.targetMap, ex.targetSpawn || ex.target);
          }
          break;
        } else {
          // Lối thoát stub
          if (ex.id === 'exit_bottom') {
            player.y = Math.min(player.y, r.y);
          }
          currentPath = [];
          showExitChip(ex.chipLabel);
        }
      }
    }

    // Tự tìm đường theo nhiệm vụ + đồng bộ nút hành động theo ngữ cảnh
    updateAutoPath();
    updateLinhDienSkillBarVisibility(); // PLOTFIELD: thanh kỹ năng ruộng Linh Điền theo khoảng cách
    updateTravel();
    var actx = computeActionContext();
    if (actx.mode !== currentActionMode) {
      currentActionMode = actx.mode;
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.setActionMode) {
        window.GameUI.setActionMode(actx.mode, actx.label);
      }
    }

    // Cập nhật quái vật trên bất kỳ bản đồ nào có quái
    if (fieldMonsters.length > 0) {
      updateFieldMonsters(dt);
    }

    // Đợt M2: bẫy săn nổ khi quái trận/đêm giẫm phải.
    modauUpdateTraps();

    // Cập nhật vùng (Zones)
    updateZone();

    // Cập nhật nhặt chiến lợi phẩm (Ground Drops)
    updateGroundDrops(dt);

    // Cập nhật đường đạn kỹ năng (Projectiles)
    updateProjectiles(dt);

    // Cập nhật hiệu ứng hình ảnh (VFX & Telegraphs)
    updateVisualEffects(dt);
    updateTribulation(dt); // Đợt T2: cảnh độ kiếp Trúc Cơ (mây tụ / 3 tia / pha kết)

    // Cập nhật chữ sát thương nổi
    updateFloatingTexts(dt);

    // Cập nhật gợn sóng nhấp chuột
    if (clickRipple) {
      clickRipple.radius += 38 * dt;
      clickRipple.alpha -= 1.8 * dt;
      if (clickRipple.alpha <= 0 || clickRipple.radius >= clickRipple.maxRadius) {
        clickRipple = null;
      }
    }

    if (exitChip.timer > 0) {
      exitChip.timer -= dt;
    }

    updateCamera(dt);

    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.update(player, mapData, {
        monsters: (mapData.id === 'rung-doc') ? fieldMonsters : [],
        skillsCd: Object.assign({}, skillCds)
      });
    }
  }

  /**
   * Đợt SWINGFIX: điểm vào của đòn thường (cả nút đánh lẫn tự đánh) — chỉ
   * BẮT ĐẦU nhịp vung kiếm; sát thương áp tại pha ra đòn trong
   * updateBasicSwing (lưỡi quét qua mục tiêu mới tính đòn), để số sát
   * thương không bao giờ hiện trước khi lưỡi kiếm tới nơi. Mọi con số
   * (công thức, bạo kích, Liên Hoàn, hồi chiêu 0,45s) giữ nguyên bản live.
   */
  function executePlayerBasicAttack(m) {
    lastCombatTime = performance.now();
    basicSwing = {
      timer: SWING_DURATION, duration: SWING_DURATION,
      target: m, struck: false, whiff: false,
      armed: !!(player && player.equipment && player.equipment.weapon)
    };
    startCombatStrip(); // Đợt COMBAT-RIG: đòn trúng phát dải combat
  }

  /** Cập nhật nhịp vung mỗi khung; tới pha ra đòn thì phát đúng một đòn. */
  function updateBasicSwing(dt) {
    if (!basicSwing) return;
    basicSwing.timer -= dt;
    var p = 1 - (basicSwing.timer / basicSwing.duration);
    if (!basicSwing.struck && p >= SWING_STRIKE_P) {
      basicSwing.struck = true;
      if (basicSwing.whiff) {
        // Vung vào không khí (bấm đánh khi không có mục tiêu): tiếng vút +
        // vệt chém cũ + vệt kiếm mới tại pha ra đòn như đòn trúng.
        var v = DIR_VECTORS[basicSwing.whiffDir] || DIR_VECTORS[0];
        if (audioAPI) audioAPI.playSlash();
        visualEffects.push({
          type: 'slash_crescent',
          x: player.x,
          y: player.y - 25,
          targetX: player.x + v.x * 46,
          targetY: player.y - 20 + v.y * 46,
          timer: 0.22,
          duration: 0.22
        });
        if (basicSwing.armed) spawnSwordArc('neutral');
        lastCombatTime = performance.now();
      } else {
        executeBasicHit(basicSwing.target);
      }
    }
    if (basicSwing.timer <= 0) basicSwing = null;
  }

  /**
   * Thân đòn thường nguyên bản (toàn bộ số học của bản live) — SWINGFIX
   * chỉ đổi THỜI ĐIỂM chạy: tại pha ra đòn của nhịp vung thay vì ngay lúc
   * bấm. Quái đã gục trong 0,13 giây lên gối (đốt cháy/chất độc/đồng đội)
   * thì đòn bỏ qua lặng lẽ như một nhát chém hụt — không đòn ma.
   */
  function executeBasicHit(m) {
    if (!m || m.state === 'dead' || m.hp <= 0) return;
    // Đợt K1: thông số đòn thường đọc từ registry (id 'basic'); ratio 1.0 nên
    // số học giữ nguyên bản live từng ly.
    var basicDef = skillsAPI ? skillsAPI.getSkill('basic') : null;
    var stats = stateAPI ? stateAPI.deriveStats(player.paths, player.equipment, undefined, player) : { attack: 10, critRate: 5 };
    var raw = (10 + (stats.attack - 10)) * (basicDef && basicDef.damage ? basicDef.damage.ratio : 1);
    // Đợt K2: đòn thường cũng là một nhịp của Tương Sinh Liên Hoàn — bước
    // chuỗi TRƯỚC khi tính sát thương để hệ số khắc dùng đúng hệ vừa
    // chuyển, uy lực nhân hệ số tầng TRƯỚC bạo kích (cùng một luật với
    // chiêu ở releaseSkill: hệ của đòn = hệ đã chuyển).
    var conv = advanceLienHoan();
    var elemFac = combatAPI ? combatAPI.getElementFactor(conv ? conv.elem : 'neutral', m.element) : 1.0;
    var dealt = combatAPI ? combatAPI.calcDamage(raw, elemFac, m.armor) : raw;
    if (conv) {
      dealt = dealt * conv.mult;
      spawnLienHoanFeedback(conv);
    }
    var isCrit = combatAPI ? combatAPI.rollCrit((stats.critRate || 5) / 100) : false;
    if (isCrit) dealt *= 1.5;

    if (audioAPI) audioAPI.playSlash();

    // Vệt chém cong thon hai đầu hướng về phía quái (nguyên thủy crescent của K1)
    spawnSlashCrescent(player.x, player.y - 25, m.x, m.y - 20, conv ? conv.elem : 'neutral', basicDef ? basicDef.tier : 1);
    // Đợt SWINGFIX: vệt kiếm dọc đúng đường lưỡi vừa quét, tâm tại điểm nắm
    if (basicSwing && basicSwing.armed) spawnSwordArc(conv ? conv.elem : 'neutral');

    monstersAPI.damageMonster(m, dealt, player);
    spawnDamageNumber(m.x, m.y - 35, Math.round(dealt), conv ? conv.elem : 'moc', isCrit);

    if (m.hp <= 0) {
      handleMonsterDeath(m);
    } else if (conv && conv.completedCycle) {
      applyLienHoanCycleBonus(basicDef, m, dealt);
    }
  }

  function updateFieldMonsters(dt) {
    var playerPos = { x: player.x, y: player.y };

    for (var i = 0; i < fieldMonsters.length; i++) {
      var m = fieldMonsters[i];

      // Xử lý quái đã chết -> đếm thời gian hồi sinh (Brief §4: thường 60s, elite 600s)
      if (m.state === 'dead') {
        // Đợt M2: quái trận theo kịch bản/đêm oán linh KHÔNG hồi sinh.
        if (m._modauNoRespawn) {
          m.deathTimer += dt;
          continue;
        }
        var spec = monstersAPI.SPECIES[m.speciesId];
        var respawnTotal = spec.respawnTime || 60;
        if (m.deathTimer >= respawnTotal) {
          // Hồi sinh lại tại nhà
          m.hp = m.maxHp;
          m.x = m.homeX;
          m.y = m.homeY;
          m.state = 'roam';
          m.deathTimer = 0;
          m.spawnGraceTimer = 2.0; // 2s ân hạn hồi sinh
          m.summonedAdds = false;
          // Đợt K2: hồi sinh sạch trạng thái khống chế/đốt của kiếp trước
          m.slowTimer = 0; m.slowRatio = 0;
          m.dotTimer = 0; m.dotDps = 0; m.dotAcc = 0;
        } else {
          m.deathTimer += dt;
        }
        continue;
      }

      // Kỹ năng tinh anh: triệu hồi 2 Thảo Tinh ở mốc 50% HP (Brief §4)
      // Đợt M2: tinh anh trận kịch bản/đêm oán linh không triệu hồi thêm.
      if (m.isElite && m.hp <= m.maxHp * 0.5 && !m.summonedAdds && !m._modauBattle && !m._modauSiege) {
        m.summonedAdds = true;
        spawnEliteAdds(m);
      }

      // Cập nhật máy trạng thái quái vật
      if (m.skillAnimTimer > 0) {
        m.skillAnimTimer = Math.max(0, m.skillAnimTimer - dt);
      }
      // Đợt N2: quái chọn mục tiêu gần nhất giữa chủ và thú đi cùng (luật
      // PROVISIONAL). Khi cưỡi, thú ở dưới chủ nên quái luôn nhắm chủ.
      var n2EffPos = playerPos;
      var n2Pet = getMainPetAlive();
      m._n2PetTarget = null;
      if (n2Pet && petVisual.init && !(player.linhThu && player.linhThu.isRiding)) {
        var n2DPet = Math.hypot(m.x - petVisual.x, m.y - petVisual.y);
        var n2DPlayer = Math.hypot(m.x - player.x, m.y - player.y);
        if (n2DPet < n2DPlayer) {
          n2EffPos = { x: petVisual.x, y: petVisual.y };
          m._n2PetTarget = n2Pet.id;
        }
      }
      monstersAPI.updateMonster(m, n2EffPos, dt, {
        onMonsterAttack: function (attacker) {
          if (attacker._n2PetTarget) handleMonsterAttackPet(attacker);
          else handleMonsterAttackPlayer(attacker);
        },
        // Đợt V1 chặng 3: truyền đồng hồ nhịp vùng để boss Hỏa đọc lịch
        // chiêu từ nhịp chung (xem monsters.js updateMonster); các boss
        // khác không dùng trường này nên hành vi cũ giữ nguyên.
        zoneClock: zoneClock
      });

      // Đợt K2: hiệu ứng đốt trừ máu theo nhịp tích lũy (không qua giáp —
      // giá trị đã chốt từ đòn gây đốt); đốt kết liễu thì tính là hạ quái
      // như một đòn thường, qua đúng handleMonsterDeath.
      if (m.dotTimer > 0 && m.dotDps > 0 && m.state !== 'dead' && m.hp > 0) {
        m.dotAcc = (m.dotAcc || 0) + m.dotDps * dt;
        if (m.dotAcc >= 1) {
          var tickDmg = Math.floor(m.dotAcc);
          m.dotAcc -= tickDmg;
          m.hp -= tickDmg;
          spawnDamageNumber(m.x, m.y - 46, tickDmg, m.dotElem || 'hoa', false);
          if (m.hp <= 0) {
            m.state = 'dead';
            m.deathTimer = 0;
            m.animRow = 4;
            handleMonsterDeath(m);
          }
        }
      }

      // Nếu quái tung kỹ năng Rễ Trói (Telegraph r=90, 1.2s nổ, 12 dmg + snare 1.5s)
      if (m.activeTelegraph) {
        var tg = m.activeTelegraph;
        var elemColors = { moc: '#8be26b', thuy: '#7fd4ff', hoa: '#ff9a5c', tho: '#e8c56b', kim: '#e8ecf2' };
        visualEffects.push({
          type: 'telegraph_re_troi',
          x: tg.x,
          y: tg.y,
          radius: tg.radius,
          timer: tg.timer,
          duration: tg.timer,
          damage: tg.damage,
          snareDuration: tg.snareDuration,
          slowRatio: tg.slowRatio || 0,
          slowDuration: tg.slowDuration || 0,
          color: tg.isBossSkill ? (elemColors[tg.element] || '#c9a0ff') : null
        });
        // MV1: lớp chuyển động riêng của skill boss, đồng bộ cùng telegraph.
        // Telegraph vẫn giữ nguyên thời lượng/sát thương; entry này chỉ là VFX.
        if (tg.isBossSkill && monstersAPI && monstersAPI.SPECIES[m.speciesId]) {
          var bossFx = monstersAPI.SPECIES[m.speciesId].skillEffect;
          if (bossFx) visualEffects.push({
            type: 'boss_skill_fx', effect: bossFx, element: tg.element,
            x: tg.x, y: tg.y, radius: tg.radius,
            timer: tg.timer, duration: tg.timer, seed: m.id.length * 0.73
          });
        }
        // Boss diễn hoạt ảnh tung chiêu song song với telegraph
        if (tg.isBossSkill) {
          m.skillAnimTimer = 0.85;
        }
        m.activeTelegraph = null;
      }
    }

    // Đợt 3: tách quái chồng nhau — mỗi con giữ khoảng cách tối thiểu 30px
    // (trước đây cả bầy dồn đúng một điểm quanh người chơi, không đọc được từng con)
    for (var si = 0; si < fieldMonsters.length; si++) {
      var sa = fieldMonsters[si];
      if (sa.state === 'dead' || sa.hp <= 0) continue;
      for (var sj = si + 1; sj < fieldMonsters.length; sj++) {
        var sb = fieldMonsters[sj];
        if (sb.state === 'dead' || sb.hp <= 0) continue;
        var sdx = sb.x - sa.x, sdy = sb.y - sa.y;
        var sd = Math.hypot(sdx, sdy);
        var minD = (sa.isElite || sb.isElite) ? 90 : 32;
        if (sd > 0.01 && sd < minD) {
          var push = (minD - sd) / 2;
          var ux = sdx / sd, uy = sdy / sd;
          sa.x -= ux * push; sa.y -= uy * push;
          sb.x += ux * push; sb.y += uy * push;
        } else if (sd <= 0.01) {
          sb.x += 16; sb.y += 8;
        }
      }
    }
  }

  function spawnEliteAdds(elite) {
    if (!monstersAPI) return;
    for (var i = 0; i < 2; i++) {
      var offset = (i === 0) ? -45 : 45;
      var add = monstersAPI.createMonster('thao_tinh', elite.x + offset, elite.y + 20, elite.homeX, elite.homeY, {
        state: 'aggro',
        spawnGraceTimer: 0
      });
      // Đợt P2C: quái triệu hồi của boss trong Tháp phải mang cùng nhãn tháp,
      // nếu không chúng sẽ nằm lại sân tháp sau khi qua tầng và hồi sinh.
      if (elite.towerTag) {
        add.towerTag = elite.towerTag;
        add.mapId = elite.mapId;
      }
      fieldMonsters.push(add);
    }
    spawnFloatingText('Triệu hồi Thảo Tinh!', elite.x, elite.y - 65, '#ffe9a8');
  }

  // Đợt N2: quái đánh trúng thú đi cùng (mục tiêu gần nhất). Thú có máu
  // riêng + giáp riêng; gục thì về chuồng dưỡng thương, đang cưỡi thì chủ
  // rơi xuống đánh bộ tiếp (luật 47§6). Bảo hộ 1 đòn 25% áp như với chủ.
  function handleMonsterAttackPet(m) {
    var pet = getMainPetAlive();
    if (!pet || m._n2PetTarget !== pet.id) { handleMonsterAttackPlayer(m); return; }
    lastCombatTime = performance.now();
    var n2Api = (typeof window !== 'undefined') ? window.GameLinhThu : null;
    var spec = n2Api ? n2Api.species(pet.speciesId) : null;
    var petElem = spec ? spec.element : 'moc';
    var def = n2Api ? n2Api.petDefense(pet) : 2;
    var elemFac = combatAPI ? combatAPI.getElementFactor(m.element, petElem) : 1.0;
    var dealt = combatAPI ? combatAPI.calcDamage(m.damage, elemFac, def) : m.damage;
    if (!m.isElite && combatAPI) dealt = combatAPI.applyOneHitProtection(dealt, pet.hpMax);
    pet.hp = Math.max(0, pet.hp - dealt);
    if (audioAPI) audioAPI.playHit();
    spawnDamageNumber(petVisual.x, petVisual.y - 45, Math.round(dealt), 'player_damage', false);
    if (pet.hp <= 0 && n2Api) {
      var wasRiding = !!(player.linhThu && player.linhThu.isRiding);
      n2Api.defeat(pet, Date.now());
      n2Api.sendToBarn(player.linhThu, pet.id);
      petVisual.init = false;
      if (stateAPI) stateAPI.savePlayer(player);
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(wasRiding
          ? 'Linh thú gục — bạn rơi xuống đánh bộ, thú đã về chuồng dưỡng thương.'
          : 'Linh thú gục — đã về chuồng dưỡng thương.');
      }
    }
  }

  function handleMonsterAttackPlayer(m) {
    // P2B: bùa vỡ cho vài giây vô địch — quái đánh trúng cũng không mất máu.
    if (p2bBlocksDamage()) return;
    // Đợt ƯU TIÊN: Bất Diệt Kim Thân (Thể Tu) — bất tử 3s, quái đánh trúng
    // cũng không mất máu.
    if (pathBlocksDamage()) return;
    lastCombatTime = performance.now();
    // Đợt P2A: trúng đòn = tự đứng dậy khỏi thiền ngay (không chờ khung sau)
    if (meditation) stopMeditation('damage');
    // Đợt M2: dính đòn thì dừng thiền định (giữ phần đã tích).
    if (modauMeditating) modauStopMeditation('hit');
    var stats = stateAPI ? stateAPI.deriveStats(player.paths, player.equipment, undefined, player) : { defense: 5 };
    var elemFac = combatAPI ? combatAPI.getElementFactor(m.element, 'moc') : 1.0;
    var rawDmg = m.damage;
    var dealt = combatAPI ? combatAPI.calcDamage(rawDmg, elemFac, stats.defense) : rawDmg;
    // Đợt ƯU TIÊN: Hộ Thể Linh Quang (Pháp Tu) giảm 30% sát thương nhận
    // vào trong 6s (số tạm).
    dealt = applyPathDamageReduction(dealt);

    // Bảo hộ 1 đòn (Brief §5 & Hồ sơ 49 §6): quái thường không gây quá 25% max HP người chơi
    if (!m.isElite && combatAPI) {
      dealt = combatAPI.applyOneHitProtection(dealt, player.hpMax);
    }

    player.hp = Math.max(0, player.hp - dealt);
    // Đợt K2: đòn nặng trúng giữa lúc vận chiêu thì ngắt chiêu (hồ sơ 52 §3)
    if (player.hp > 0) tryInterruptCast(dealt);
    if (audioAPI) audioAPI.playHit();
    triggerScreenShake(0.2, 5);

    // Làm chậm nếu trúng đòn Nhện Rừng Xanh
    if (m.slowOnHit) {
      playerSlowTimer = m.slowOnHit.duration;
      playerSlowRatio = m.slowOnHit.ratio;
    }

    spawnDamageNumber(player.x, player.y - 45, Math.round(dealt), 'player_damage', false);

    if (player.hp <= 0) {
      handlePlayerDeath({ cause: 'monster', killerId: m.speciesId || m.id || null, killerName: m.name || m.speciesId || '' });
    }
  }

  function handleMonsterDeath(m) {
    // P2D: bot luận võ không đi đường thưởng thường (tu vi/rơi đồ/chuỗi săn).
    if (m && m.luanVoBot) {
      if (targetMonster === m) targetMonster = null;
      return;
    }

    // Đợt ƯU TIÊN: diệt thích khách cuối cùng của toán phục kích Huyết Bạc
    // Cung → rơi CHẮC CHẮN 1 Yêu Đan cấp 1 vào túi trực tiếp (không qua
    // rollDrops, không để hụt). Chỉ khi người chơi chưa có đan.
    if (m && m.ambushTag === 'huyet-bac-cung') {
      var ambushLeft = liveAmbushCount();
      if (ambushLeft <= 0 && !(stateAPI && stateAPI.hasItemInBag && stateAPI.hasItemInBag(player, 'yeu-dan-cap-1', 1))) {
        if (stateAPI) stateAPI.addItemToBag(player, 'yeu-dan-cap-1', 1);
        spawnFloatingText('+1 Yêu Đan cấp 1', player.x, player.y - 55, '#ffe9a8');
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Đã diệt cả toán phục kích — nhận được 1 Yêu Đan cấp 1!');
        }
      }
    }
    // 1. Tăng Chuỗi Săn (+1/kill, thời gian 20s)
    if (stateAPI) {
      stateAPI.incrementHuntChain(player);
    }

    // 2. Tích lũy Tu vi Mộc theo trần mềm ngày (65/ngày)
    var dateKey = new Date().toISOString().slice(0, 10);
    if (!player.daily) player.daily = {};
    if (!player.daily[dateKey]) player.daily[dateKey] = { farmTuVi: 0, farmLinhThach: 0 };
    var todayData = player.daily[dateKey];

    // Đợt 4A: tu vi cộng vào đường theo hệ của quái (trước đây khóa cứng đường Mộc)
    var tuViElem = m.tuViElement || 'moc';
    var rawTuVi = (m.tuViAmount !== undefined && m.tuViAmount !== null) ? m.tuViAmount : (m.tuViMoc || 2);
    var gainedTuVi = stateAPI ? stateAPI.calcTuViGain(todayData.farmTuVi, rawTuVi) : rawTuVi;
    if (!player.paths[tuViElem]) player.paths[tuViElem] = { tuVi: 0 };
    // Đợt T1: TRẦN TU VI THEO MỐC — tu vi săn được không vượt trần của mốc
    // chưa đột phá (hồ sơ 02 §1/§3.3). Bể ngày 65 vẫn áp trước như cũ (D.2
    // giữ nguyên); trần mốc kẹp tiếp sau: đạt trần thì dừng tăng dù bể còn,
    // và bể ngày chỉ tính phần tu vi THỰC nhận. Tu vi sẵn có vượt trần (save
    // cũ) không bao giờ bị cắt — addTuViCapped chỉ không cộng thêm.
    var cappedAtMoc = false;
    if (stateAPI && stateAPI.addTuViCapped) {
      var beforeCap = gainedTuVi;
      gainedTuVi = stateAPI.addTuViCapped(player, tuViElem, gainedTuVi);
      cappedAtMoc = gainedTuVi < beforeCap;
    } else {
      player.paths[tuViElem].tuVi += gainedTuVi;
    }
    // REALMFIX: đồng bộ nhãn cảnh giới ngay khi tu vi đổi (trước đây nhãn
    // chỉ đổi ở savePlayer/loadPlayer — hạ quái không lưu ngay nên HUD
    // phải chờ; nay nhãn khớp hạng tại đúng khoảnh khắc cộng tu vi)
    if (stateAPI && stateAPI.syncRealmLabel) stateAPI.syncRealmLabel(player);
    todayData.farmTuVi += gainedTuVi;

    // Đợt N2: thú đi cùng hưởng kinh nghiệm riêng + hảo cảm từ trận đi cùng
    // (tỉ lệ chia PROVISIONAL) — KHÔNG đẻ thêm tu vi cho chủ.
    if (typeof window !== 'undefined' && window.GameLinhThu && player.linhThu) {
      var n2Pet = window.GameLinhThu.getMainPet(player);
      if (n2Pet && !window.GameLinhThu.isDown(n2Pet)) {
        var n2Exp = Math.max(1, Math.round(gainedTuVi * window.GameLinhThu.CONSTANTS.PET_EXP_SHARE));
        var n2Lv = window.GameLinhThu.gainPetExp(n2Pet, n2Exp);
        window.GameLinhThu.addAffection(n2Pet, window.GameLinhThu.CONSTANTS.AFFECTION_PER_KILL);
        if (n2Lv.leveled) spawnFloatingText('Linh thú lên cấp ' + n2Pet.level + '!', m.x, m.y - 60, '#ffe9a8');
      }
    }

    if (player.farmSession) {
      player.farmSession.kills++;
      player.farmSession.tuViMoc += gainedTuVi;
    }

    var tuViNames = { moc: 'Mộc', thuy: 'Thủy', hoa: 'Hỏa', tho: 'Thổ', kim: 'Kim' };
    var tuViColors = { moc: '#55d882', thuy: '#7fd4ff', hoa: '#ff9a5c', tho: '#e8c56b', kim: '#e8ecf2' };
    // Đợt M2: loài phàm nhân/oán linh có tuViAmount 0 (chưa tu luyện) — không
    // hiện dòng tu vi "+0" gây nhiễu; các loài khác giữ nguyên.
    var modauNoTuViText = (m.speciesId === 'tay_chan_matam' || m.speciesId === 'ma_tam' || m.speciesId === 'ga_rung' || m.speciesId === 'oan_linh' || m.speciesId === 'oan_linh_dau_dan');
    if (!modauNoTuViText) {
      if (cappedAtMoc && gainedTuVi <= 0) {
        spawnFloatingText('Tu vi ' + (tuViNames[tuViElem] || 'Mộc') + ' đã đầy trần mốc — hãy Đột Phá Tiểu Mốc!', m.x, m.y - 25, '#ffd76a');
      } else {
        spawnFloatingText('+' + gainedTuVi + ' Tu vi ' + (tuViNames[tuViElem] || 'Mộc'), m.x, m.y - 25, tuViColors[tuViElem] || '#55d882');
      }
    }

    // Đợt T1: hạ quái TINH ANH trong lúc ở tầng 6 = hoàn thành tiểu bình cảnh
    // của mốc 6->7 (hồ sơ 06 — điều kiện phụ lên tầng 7).
    if (m.isElite && typeof window !== 'undefined' && window.GameTieuMoc && window.GameTieuMoc.noteEliteKill) {
      window.GameTieuMoc.noteEliteKill(player);
    }

    // 3. Tiến độ nhiệm vụ (Săn 5 Thảo Tinh ở Rừng Độc)
    if (player.quests && player.quests.talked_linhnhi && !player.quests.huntCompleted && m.mapId === 'rung-doc') {
      if (m.speciesId === 'thao_tinh') {
        player.quests.thaotinhKills = (player.quests.thaotinhKills || 0) + 1;
        if (player.quests.thaotinhKills >= 5) {
          player.quests.huntCompleted = true;
          // Thưởng 10 Linh Thạch nhiệm vụ (không tính vào trần farm)
          player.linhThach = (player.linhThach || 0) + 10;
          if (audioAPI) audioAPI.playChime();
          if (typeof window !== 'undefined' && window.GameUI) {
            window.GameUI.showToast('Nhiệm vụ hoàn thành! Nhận 10 Linh Thạch thưởng.');
          }
        }
      }
    }

    // Bộ đếm quái cho chuỗi nhiệm vụ chính (Đợt 6 - Việc 1)
    if (player.quests) {
      if (m.speciesId === 'nhen_xanh') {
        player.quests.nhenKills = (player.quests.nhenKills || 0) + 1;
      }
      if (m.speciesId === 'han_xa' || m.speciesId === 'bang_xa') {
        player.quests.bangXaKills = (player.quests.bangXaKills || 0) + 1;
      }
    }

    // Đợt E4: Cập nhật nhiệm vụ dạng dữ liệu (quests.js)
    var qAPI2 = (typeof window !== 'undefined' && window.GameQuests)
      ? window.GameQuests
      : (typeof global !== 'undefined' && global.GameQuests ? global.GameQuests : (typeof require !== 'undefined' ? (function () { try { return require('./quests.js'); } catch (e) { return null; } })() : null));
    if (qAPI2 && qAPI2.onMonsterKilled) {
      qAPI2.onMonsterKilled(player, m);
    }

    // Thống kê cá nhân (Đợt 6 - mục 15, hồ sơ 29 mục 5)
    if (!player.stats) player.stats = { playSec: 0, kills: 0, bossKills: 0, harvests: 0, refines: 0 };
    player.stats.kills = (player.stats.kills || 0) + 1;
    if (m.isBoss) player.stats.bossKills = (player.stats.bossKills || 0) + 1;

    // 4. Rớt chiến lợi phẩm (Brief §6)
    var chainCount = (player.huntChain && player.huntChain.count) || 0;
    var drops = monstersAPI.rollDrops(m.speciesId, chainCount);
    var nowSec = performance.now() / 1000;

    for (var d = 0; d < drops.length; d++) {
      var dropItem = drops[d];
      var dropX = m.x + (Math.random() - 0.5) * 36;
      var dropY = m.y + (Math.random() - 0.5) * 24;

      groundDrops.push({
        itemId: dropItem.itemId,
        count: dropItem.count,
        x: dropX,
        y: dropY,
        spawnTime: nowSec,
        ownerUntil: nowSec + 30.0, // Khóa chủ nhân 30s
        despawnTime: nowSec + 60.0  // Biến mất sau 60s
      });
    }

    // Đợt P2H (15§6): TÀN ĐỒ — đường CỘNG THÊM sau rơi đồ thường.
    // KHÔNG sửa `rollDrops`; module tự quyết tỉ lệ, engine chỉ thả xuống đất
    // như mọi món rơi khác (cùng khóa chủ nhân/thời gian biến mất).
    if (typeof window !== 'undefined' && window.GameP2H && window.GameP2H.rollKillDrop) {
      var p2hDrop = window.GameP2H.rollKillDrop(player, m);
      if (p2hDrop) {
        groundDrops.push({
          itemId: p2hDrop.itemId,
          count: p2hDrop.count,
          x: m.x + (Math.random() - 0.5) * 30,
          y: m.y + (Math.random() - 0.5) * 20,
          spawnTime: nowSec,
          ownerUntil: nowSec + 30.0,
          despawnTime: nowSec + 60.0
        });
      }
    }
    // Đợt M2: tiền đồng rơi + đếm hạ quái trận Mã Tam/đêm oán linh.
    modauOnMonsterDeath(m);

    if (targetMonster === m) {
      targetMonster = null;
    }
  }

  function handlePlayerDeath(info) {
    // P2D (sửa J1/J2 — nhánh này PHẢI đứng trước khối P2B): chết trong
    // luận võ -> hồi sinh ngay tại sảnh chờ, không mất gì, không ăn bể
    // lượt, không qua hồn/trọng thương của P2B (47§5). Trận đang chạy
    // thắng kiểm vùng (vùng Sảnh chồng vùng tháp); lượt leo tháp đang
    // chạy thì không áp luật luận võ — xem GameLuanVo.isLuanVoRuleActive.
    var _lvRule = false;
    if (typeof window !== 'undefined' && window.GameLuanVo) {
      if (typeof window.GameLuanVo.isLuanVoRuleActive === 'function') {
        _lvRule = window.GameLuanVo.isLuanVoRuleActive();
      } else if (typeof window.GameLuanVo.isInSanhThiDau === 'function') {
        _lvRule = window.GameLuanVo.isInSanhThiDau();
      }
    }
    if (_lvRule && player) {
      if (window.GameLuanVo.onPlayerDeathInSanh) window.GameLuanVo.onPlayerDeathInSanh();
      player.hp = player.hpMax;
      player.linhLuc = player.linhLucMax;
      var spot = window.GameLuanVo.getWaitingSpot ? window.GameLuanVo.getWaitingSpot() : null;
      if (spot) { player.x = spot.x; player.y = spot.y; }
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.hideDeathModal();
        window.GameUI.refreshHUD();
        window.GameUI.showToast('Hồi sinh tại Sảnh Thi Đấu');
      }
      return;
    }
    info = info || {};
    var api = getP2BApi();
    var nowMs = Date.now();

    if (api && player) {
      api.ensureState(player);
      // Đang ở trạng thái hồn: hazard/boss gọi lại cũng không mở lại chuông/modal.
      if (api.isSoulActive(nowMs)) { player.hp = 0; return; }
      // Cái chết này đã ghi log + mở hồn rồi (modal đang chờ người chơi chọn
      // đường hồi sinh) — các nguồn sát thương nền gọi lại thì bỏ qua.
      if (p2bDeathHandled) { player.hp = 0; return; }
      // Lưới an toàn: đang vô địch sau khi bùa vỡ thì không thể chết.
      if (api.isInvulnerable(player, nowMs)) {
        player.hp = Math.max(1, Math.round((player.hpMax || 100) * 0.05));
        return;
      }
      // Bùa Hộ Mệnh (47§7): bùa vỡ thay cho cái chết, mất 1 lá khỏi túi.
      var saved = api.tryCharmSave(player, nowMs);
      if (saved) {
        if (stateAPI) stateAPI.savePlayer(player);
        if (audioAPI && audioAPI.playChime) audioAPI.playChime();
        spawnFloatingText('Bùa Hộ Mệnh vỡ!', player.x, player.y - 60, '#ffe9a8');
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast('Bùa Hộ Mệnh vỡ, cứu mạng! Còn ' + saved.hp + ' máu, vô địch ' +
            saved.invulnSec + ' giây.');
          window.GameUI.refreshHUD();
        }
        return;
      }

      p2bDeathHandled = true;
      player.hp = 0;
      if (stateAPI) stateAPI.breakHuntChain(player);
      if (audioAPI) audioAPI.playDeathGong();

      // Điểm tử (47§4) + log chết cho sổ tử P2F (48§7/§8), rồi mới vào hồn (48§2).
      api.setDeathPoint(player, { x: player.x, y: player.y }, currentMapId, (mapData && mapData.name) || '', nowMs);
      api.recordDeath(player, {
        mapId: currentMapId,
        mapName: (mapData && mapData.name) || '',
        x: player.x,
        y: player.y,
        cause: info.cause || 'environment',
        killerId: info.killerId || null,
        killerName: info.killerName || '',
        realm: player.realm || ''
      }, nowMs);
      api.beginSoul(nowMs, { x: player.x, y: player.y }, currentMapId);
      p2bLastSoulSec = api.P2B_CONST.SOUL_MAX_SEC;
      if (stateAPI) stateAPI.savePlayer(player);
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showDeathModal(player.revivalPool);
        if (window.GameUI.setDeathSoulStatus) window.GameUI.setDeathSoulStatus(p2bLastSoulSec);
      }
      return;
    }

    // Đường lùi khi thiếu module P2B (không xảy ra trong luồng chơi thật).
    player.hp = 0;
    // Đợt M2: chết -> trận theo kịch bản + đêm oán linh đặt lại từ đầu,
    // đánh lại vô hạn, không mất đồ/mất tiền; thiền định dừng.
    var mdDeath = getMoDauAPI();
    if (mdDeath && player) {
      mdDeath.resetBattle(player);
      mdDeath.resetSiege(player);
      mdDeath.stopMeditation(player);
      modauSiegeRestTimer = 0;
      modauCycle = null;
      modauControlLock = 0;
      modauMeditating = false;
      modauClearScriptedMonsters();
    }
    if (stateAPI) {
      stateAPI.breakHuntChain(player);
    }
    if (audioAPI) audioAPI.playDeathGong();
    if (typeof window !== 'undefined' && window.GameUI) {
      window.GameUI.showDeathModal(player.revivalPool);
    }
  }

  // P2D: móc hẹp cho Luận Võ (js/luan-vo.js) — sinh/thu bot trong fieldMonsters.
  function spawnLuanVoBot(speciesId, x, y) {
    if (!monstersAPI || !monstersAPI.createMonster) return null;
    var m = monstersAPI.createMonster(speciesId, x, y, x, y, {
      state: 'aggro',
      spawnGraceTimer: 1.0
    });
    m.mapId = currentMapId;
    m.luanVoBot = true;
    fieldMonsters.push(m);
    return m;
  }
  function removeLuanVoBot(m) {
    if (!m) return;
    var idx = fieldMonsters.indexOf(m);
    if (idx >= 0) fieldMonsters.splice(idx, 1);
    if (targetMonster === m) targetMonster = null;
  }
  function clearLuanVoBots() {
    for (var i = fieldMonsters.length - 1; i >= 0; i--) {
      var m = fieldMonsters[i];
      if (!m || !m.luanVoBot) continue;
      if (targetMonster === m) targetMonster = null;
      fieldMonsters.splice(i, 1);
    }
  }

  function handleRevive(type) {
    autoPath.active = false; // Hồi sinh -> dừng tự tìm đường
    var revived = false;
    if (type === 'spot') {
      if (stateAPI && stateAPI.revivePlayer(player, 'spot')) {
        // Đẩy lùi quái gần điểm chết về trạng thái roam/nhà
        for (var i = 0; i < fieldMonsters.length; i++) {
          var m = fieldMonsters[i];
          if (Math.hypot(m.x - player.x, m.y - player.y) < 300) {
            m.state = 'return';
          }
        }
        revived = true;
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.hideDeathModal();
          window.GameUI.showToast('Đã hồi sinh tại chỗ');
        }
      }
    } else {
      // Về Miếu Hoang: miễn phí, chuyển map về Miếu
      if (stateAPI) {
        stateAPI.revivePlayer(player, 'home');
      }
      revived = true;
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.hideDeathModal();
      }
      var templeSpawn = { x: 560, y: 620 };
      switchMap('mieu_hoang', templeSpawn);
    }

    // P2B: gỡ hồn, cộng trọng thương, ghi mốc hồi sinh vào log, ánh sáng hoàn hồn.
    if (revived) {
      p2bDeathHandled = false;
      if (getP2BApi()) p2bOnRevived(type);
    }
  }

  function updateGroundDrops(dt) {
    var nowSec = performance.now() / 1000;
    var dateKey = new Date().toISOString().slice(0, 10);
    if (!player.daily) player.daily = {};
    if (!player.daily[dateKey]) player.daily[dateKey] = { farmTuVi: 0, farmLinhThach: 0 };
    var todayData = player.daily[dateKey];

    for (var i = groundDrops.length - 1; i >= 0; i--) {
      var drop = groundDrops[i];

      // Hết hạn biến mất
      if (nowSec >= drop.despawnTime) {
        groundDrops.splice(i, 1);
        continue;
      }

      // Người chơi bước qua để nhặt (khoảng cách <= 26px, hoặc <= 72px nếu bật Tự Nhặt Đồ)
      var curSettings = stateAPI ? stateAPI.loadSettings() : null;
      var maxPickupDist = (curSettings && curSettings.autoPickup === true) ? 72 : 26;
      var dist = Math.hypot(player.x - drop.x, player.y - drop.y);
      var canCollect = dist <= 26;
      if (!canCollect && dist <= maxPickupDist) {
        // Đợt 6 (mục 15, hồ sơ 25): tự nhặt chỉ áp cho vật phẩm từ phẩm đã chọn trở lên
        var minRank = (curSettings && curSettings.autoPickupRank) ? Number(curSettings.autoPickupRank) : 1;
        var dropDef = monstersAPI && monstersAPI.ITEM_DEFS ? monstersAPI.ITEM_DEFS[drop.itemId] : null;
        var rankMap = { common: 1, good: 2, rare: 3, epic: 4, legend: 5 };
        var dropRank = dropDef ? (rankMap[dropDef.quality] || 1) : 1;
        canCollect = dropRank >= minRank;
      }
      if (canCollect) {
        collectDropAtIndex(i, todayData);
      }
    }
  }

  function updateProjectiles(dt) {
    for (var i = projectiles.length - 1; i >= 0; i--) {
      var p = projectiles[i];
      if (!p.target || p.target.state === 'dead') {
        projectiles.splice(i, 1);
        continue;
      }

      var dx = p.target.x - p.x;
      var dy = (p.target.y - 25) - p.y;
      var dist = Math.hypot(dx, dy);
      var moveStep = p.speed * dt;

      if (dist <= moveStep) {
        // Đạn chạm đích: giải quyết qua cùng đường resolveSkillHit như chiêu tức thì
        var def = p.skillId && skillsAPI ? skillsAPI.getSkill(p.skillId) : null;
        if (def) {
          var dealtP = resolveSkillHit(def, p.target, p.raw, p.element);
          // Đợt K2: đạn mang cờ hoàn vòng Liên Hoàn từ lúc phát chiêu
          if (p.cycleBonus) applyLienHoanCycleBonus(def, p.target, dealtP);
        } else {
          var elemFac = combatAPI ? combatAPI.getElementFactor(p.element, p.target.element) : 1.0;
          var dealt = combatAPI ? combatAPI.calcDamage(p.raw, elemFac, p.target.armor) : p.raw;
          var isCrit = combatAPI ? combatAPI.rollCrit(0.05) : false;
          if (isCrit) dealt *= 1.5;
          monstersAPI.damageMonster(p.target, dealt, player);
          spawnDamageNumber(p.target.x, p.target.y - 40, Math.round(dealt), p.element, isCrit);
          // Đợt N2: đạn thú (không có skillId) cũng có hiệu ứng trúng đích theo hệ.
          spawnImpactFx(p.target.x, p.target.y, p.element, null);
          if (p.target.hp <= 0) {
            handleMonsterDeath(p.target);
          }
        }
        projectiles.splice(i, 1);
      } else {
        p.x += (dx / dist) * moveStep;
        p.y += (dy / dist) * moveStep;
        // Ghi vệt đuôi: giữ tối đa 14 điểm vị trí gần nhất cho renderer vẽ dải mờ dần
        if (p.trail) {
          p.trail.push({ x: p.x, y: p.y });
          if (p.trail.length > 14) p.trail.shift();
        }
      }
    }
  }

  function updateVisualEffects(dt) {
    for (var i = visualEffects.length - 1; i >= 0; i--) {
      var vfx = visualEffects[i];
      vfx.timer -= dt;

      // Đợt K1: cập nhật vật lý cho các nguyên thủy VFX mới
      if (vfx.kind === 'blood' && vfx.drops) {
        for (var bd = vfx.drops.length - 1; bd >= 0; bd--) {
          var drp = vfx.drops[bd];
          drp.vy += 420 * dt; drp.x += drp.vx * dt; drp.y += drp.vy * dt;
          if (drp.y >= drp.groundY) vfx.drops.splice(bd, 1);
        }
      } else if (vfx.kind === 'burst' && vfx.particles) {
        for (var bp = 0; bp < vfx.particles.length; bp++) {
          var pt = vfx.particles[bp];
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          var dragF = Math.max(0, 1 - (pt.drag || 3) * dt);
          pt.vx *= dragF;
          pt.vy = pt.vy * dragF + (vfx.elem === 'hoa' ? -55 : 42) * dt; pt.rot = (pt.rot || 0) + (pt.spin || 0) * dt;
        }
      } else if (vfx.kind === 'gather' && vfx.followPlayer && player) {
        vfx.x = player.x;
        vfx.y = player.y - 30;
      } else if (vfx.kind === 'rain') {
        // Mưa đạn theo nhịp: duy trì ~14 giọt trong bán kính, rơi nhanh, chạm đất thì tái sinh trên cao
        if (!vfx.drops) vfx.drops = [];
        var targetDrops = 14;
        while (vfx.drops.length < targetDrops) {
          var ang = Math.random() * Math.PI * 2;
          var rr = Math.sqrt(Math.random()) * (vfx.radius || 50);
          vfx.drops.push({
            x: vfx.x + Math.cos(ang) * rr,
            y: vfx.y - 70 - Math.random() * 50,
            groundY: vfx.y + Math.sin(ang) * rr * 0.42,
            vy: 330 + Math.random() * 120
          });
        }
        for (var rd = vfx.drops.length - 1; rd >= 0; rd--) {
          var dr = vfx.drops[rd];
          dr.y += dr.vy * dt;
          if (dr.y >= dr.groundY) vfx.drops.splice(rd, 1);
        }
      }

      // Xử lý nổ kỹ năng Rễ Trói khi hết 1.2s telegraph
      if (vfx.type === 'telegraph_re_troi' && vfx.timer <= 0) {
        var distToPlayer = Math.hypot(player.x - vfx.x, player.y - vfx.y);
        if (distToPlayer <= vfx.radius && !p2bBlocksDamage() && !pathBlocksDamage()) {
          // Đợt ƯU TIÊN: Hộ Thể Linh Quang cũng giảm sát thương nổ telegraph.
          var _tdDealt = applyPathDamageReduction(vfx.damage);
          player.hp = Math.max(0, player.hp - _tdDealt);
          // Đợt K2: nổ trấn vùng của boss cũng là đòn nặng — ngắt vận chiêu
          if (player.hp > 0) tryInterruptCast(_tdDealt);
          playerSnareTimer = vfx.snareDuration;
          if (vfx.slowRatio && vfx.slowDuration) {
            playerSlowTimer = Math.max(playerSlowTimer, vfx.slowDuration);
            playerSlowRatio = vfx.slowRatio;
          }
          spawnDamageNumber(player.x, player.y - 45, _tdDealt, 'player_damage', false);
          if (audioAPI) audioAPI.playHit();
          if (player.hp <= 0) handlePlayerDeath({ cause: 'boss_skill', killerName: 'Rễ Trói' });
        }
      }

      if (vfx.timer <= 0) {
        visualEffects.splice(i, 1);
      }
    }
  }

  function updateFloatingTexts(dt) {
    for (var i = floatingTexts.length - 1; i >= 0; i--) {
      var ft = floatingTexts[i];
      ft.y -= 30 * dt;
      ft.timer -= dt;
      if (ft.timer <= 0) {
        floatingTexts.splice(i, 1);
      }
    }
  }

  // BLOOD-FX 2026-12-26: giọt máu trọng lực + sương máu + vệt mặt đất.
  function spawnBloodFx(x, y, amount, isCrit) {
    var n = Math.min(26, 8 + Math.round((amount || 0) / 4) + (isCrit ? 10 : 0));
    if (typeof currentQuality !== 'undefined' && currentQuality === 'thap') n = Math.ceil(n / 2);
    var drops = [];
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2;
      var sp = 35 + Math.random() * (isCrit ? 130 : 85);
      drops.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.55 - 55 - Math.random() * 45,
        size: 2.4 + Math.random() * (isCrit ? 4.2 : 3.2), groundY: y + 34 + Math.random() * 26 });
    }
    visualEffects.push({ kind: 'blood', x: x, y: y, timer: 0.85, duration: 0.85, drops: drops, crit: !!isCrit });
    visualEffects.push({ kind: 'blood_splat', x: x, y: y + 40, timer: 2.6, duration: 2.6,
      rx: 16 + Math.random() * 14 + (isCrit ? 10 : 0), seed: Math.random() * 10 });
  }

  function spawnDamageNumber(x, y, amount, type, isCrit) {
    spawnBloodFx(x, y + 18, amount, isCrit);
    var curSettings = stateAPI ? stateAPI.loadSettings() : null;
    if (curSettings && curSettings.showDamageNumbers === false) return;
    floatingTexts.push({
      text: '-' + amount,
      x: x + (Math.random() - 0.5) * 16,
      y: y,
      type: type,
      isCrit: !!isCrit,
      timer: 0.9,
      duration: 0.9
    });
  }

  function spawnFloatingText(text, x, y, color) {
    floatingTexts.push({
      text: text,
      x: x,
      y: y,
      customColor: color,
      timer: 1.1,
      duration: 1.1
    });
  }

  var currentZoneId = null;
  function updateZone() {
    if (!player || !mapData || !mapData.zones || mapData.zones.length === 0) {
      currentZoneId = null;
      return;
    }
    var foundZone = null;
    for (var i = 0; i < mapData.zones.length; i++) {
      var z = mapData.zones[i];
      if (z.rect &&
          player.x >= z.rect.x && player.x <= z.rect.x + z.rect.w &&
          player.y >= z.rect.y && player.y <= z.rect.y + z.rect.h) {
        foundZone = z;
        break;
      }
    }
    if (foundZone) {
      if (foundZone.id !== currentZoneId) {
        currentZoneId = foundZone.id;
        if (typeof window !== 'undefined' && window.GameUI && window.GameUI.showZoneTitle) {
          window.GameUI.showZoneTitle(foundZone.name, foundZone.desc);
        }
      }
    } else {
      currentZoneId = null;
    }
  }

  function getCurrentZone() {
    if (!player || !mapData || !mapData.zones) return null;
    for (var i = 0; i < mapData.zones.length; i++) {
      var z = mapData.zones[i];
      if (z.rect &&
          player.x >= z.rect.x && player.x <= z.rect.x + z.rect.w &&
          player.y >= z.rect.y && player.y <= z.rect.y + z.rect.h) {
        return z;
      }
    }
    return null;
  }

  var screenShakeTimer = 0;
  var screenShakeIntensity = 0;

  function triggerScreenShake(duration, intensity) {
    var s = stateAPI ? stateAPI.loadSettings() : null;
    if (s && s.screenShake === false) return;
    screenShakeTimer = duration || 0.2;
    screenShakeIntensity = intensity || 5;
  }

  // MAPLIVE 2026-12-26: camera bám mượt (lerp theo dt, không phụ thuộc fps);
  // gọi không dt (nạp game/đổi map) hoặc nhảy xa (teleport) thì chốt ngay.
  function updateCamera(dt) {
    if (!player || !mapData) return;

    var targetCamX = player.x - camera.viewportW / 2;
    var targetCamY = player.y - camera.viewportH / 2;
    var wantX, wantY;
    if (camera.viewportW >= mapData.width) {
      wantX = (mapData.width - camera.viewportW) / 2;
    } else {
      wantX = Math.max(0, Math.min(mapData.width - camera.viewportW, targetCamX));
    }
    if (camera.viewportH >= mapData.height) {
      wantY = (mapData.height - camera.viewportH) / 2;
    } else {
      wantY = Math.max(0, Math.min(mapData.height - camera.viewportH, targetCamY));
    }
    var dx = wantX - camera.x, dy = wantY - camera.y;
    if (!dt || Math.hypot(dx, dy) > Math.max(camera.viewportW, camera.viewportH) * 0.75) {
      camera.x = wantX; camera.y = wantY;
    } else {
      var k = 1 - Math.exp(-dt * 6.5);
      camera.x += dx * k; camera.y += dy * k;
      if (Math.abs(wantX - camera.x) < 0.05) camera.x = wantX;
      if (Math.abs(wantY - camera.y) < 0.05) camera.y = wantY;
    }
  }

  // ============================================================
  // Đợt DANMAP: TRẠNG THÁI & VẼ THỦ TỤC PHÒNG LUYỆN ĐAN & ĐAN LÔ
  // ============================================================
  function isDanLoBurning() {
    if (typeof window !== 'undefined' && window.__danLoBurningUntil && Date.now() < window.__danLoBurningUntil) {
      return true;
    }
    if (player && player.luyenDan && player.luyenDan.lastRefineAt) {
      if (Date.now() - player.luyenDan.lastRefineAt < 60000) return true;
    }
    return false;
  }

  function drawPhongLuyenDanProceduralBg(ctx, w, h) {
    var nowSec = performance.now() / 1000;
    ctx.save();

    // 1. Sàn phòng: gạch lát đá sẫm màu cổ kính
    ctx.fillStyle = '#1e1814';
    ctx.fillRect(0, 0, w, h);

    // Kẻ lưới gạch lát sàn (60x60 px) với vân đá
    ctx.strokeStyle = 'rgba(60, 48, 38, 0.45)';
    ctx.lineWidth = 1.5;
    for (var gx = 60; gx < w - 60; gx += 60) {
      ctx.beginPath();
      ctx.moveTo(gx, 100);
      ctx.lineTo(gx, 755);
      ctx.stroke();
    }
    for (var gy = 120; gy < 755; gy += 60) {
      ctx.beginPath();
      ctx.moveTo(60, gy);
      ctx.lineTo(w - 60, gy);
      ctx.stroke();
    }

    // 2. Tường phòng (Nội thất khép kín)
    // Tường Bắc (y: 0..100): Vách gỗ trầm hương son đỏ viền vàng
    var wallNorthGrad = ctx.createLinearGradient(0, 0, 0, 100);
    wallNorthGrad.addColorStop(0, '#150d0a');
    wallNorthGrad.addColorStop(0.7, '#2c1810');
    wallNorthGrad.addColorStop(1, '#422416');
    ctx.fillStyle = wallNorthGrad;
    ctx.fillRect(0, 0, w, 100);

    // Phào chân tường Bắc viền vàng đồng
    ctx.fillStyle = '#6a4a28';
    ctx.fillRect(0, 96, w, 5);
    ctx.fillStyle = '#a67c42';
    ctx.fillRect(0, 99, w, 2);

    // Tường Tây (x: 0..60) và Đông (x: w-60..w)
    var wallSideGrad = ctx.createLinearGradient(0, 0, 60, 0);
    wallSideGrad.addColorStop(0, '#150d0a');
    wallSideGrad.addColorStop(1, '#2c1810');
    ctx.fillStyle = wallSideGrad;
    ctx.fillRect(0, 100, 60, 655);

    var wallEastGrad = ctx.createLinearGradient(w - 60, 0, w, 0);
    wallEastGrad.addColorStop(0, '#2c1810');
    wallEastGrad.addColorStop(1, '#150d0a');
    ctx.fillStyle = wallEastGrad;
    ctx.fillRect(w - 60, 100, 60, 655);

    // Tường Nam (y: 755..800) với ô cửa ở giữa
    var midX = Math.round(w / 2);
    var doorLeft = midX - 35;
    var doorWidth = 70;
    var doorRight = doorLeft + doorWidth;
    ctx.fillStyle = '#24140e';
    ctx.fillRect(0, 755, doorLeft, 45);
    ctx.fillRect(doorRight, 755, w - doorRight, 45);
    // Ngưỡng cửa Nam (Threshold) lát đá hoa cương xám
    ctx.fillStyle = '#4a443e';
    ctx.fillRect(doorLeft, 755, doorWidth, 45);
    ctx.strokeStyle = '#8a7a6a';
    ctx.lineWidth = 2;
    ctx.strokeRect(doorLeft, 755, doorWidth, 45);

    // Hoành phi thư pháp tường Bắc: "ĐAN PHÒNG TÔNG MÔN"
    ctx.fillStyle = '#221108';
    ctx.fillRect(midX - 100, 20, 200, 44);
    ctx.strokeStyle = '#c69c4c';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(midX - 100, 20, 200, 44);
    ctx.font = 'bold 16px "Be Vietnam Pro", serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f5d68b';
    ctx.fillText('ĐAN ĐẠO THÔNG THIÊN', midX, 48);

    // Kệ thảo dược góc Tây Bắc (x: 100, y: 110, w: 160, h: 60)
    ctx.fillStyle = '#3a2216';
    ctx.fillRect(100, 110, 160, 60);
    ctx.strokeStyle = '#6d4529';
    ctx.lineWidth = 2;
    ctx.strokeRect(100, 110, 160, 60);
    ctx.font = '11px sans-serif';
    ctx.fillStyle = '#c7ab7c';
    ctx.fillText('Kệ Thảo Dược', 180, 145);

    // Giá đan phương góc Đông Bắc (x: w - 260, y: 110, w: 160, h: 60)
    var shelfEastX = w - 260;
    ctx.fillStyle = '#3a2216';
    ctx.fillRect(shelfEastX, 110, 160, 60);
    ctx.strokeStyle = '#6d4529';
    ctx.lineWidth = 2;
    ctx.strokeRect(shelfEastX, 110, 160, 60);
    ctx.font = '11px sans-serif';
    ctx.fillStyle = '#c7ab7c';
    ctx.fillText('Giá Đan Phương', shelfEastX + 80, 145);

    // Bồ Đoàn góc Tây (x: 260, y: 300)
    var boDoanX = 260, boDoanY = 300;
    ctx.save();
    ctx.fillStyle = 'rgba(10, 10, 10, 0.4)';
    ctx.beginPath();
    ctx.ellipse(boDoanX, boDoanY + 8, 28, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    var matGrad = ctx.createRadialGradient(boDoanX, boDoanY, 5, boDoanX, boDoanY, 26);
    matGrad.addColorStop(0, '#8c7d52');
    matGrad.addColorStop(0.7, '#635532');
    matGrad.addColorStop(1, '#483c20');
    ctx.fillStyle = matGrad;
    ctx.beginPath();
    ctx.ellipse(boDoanX, boDoanY, 26, 14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#b89b4b';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.font = '10px sans-serif';
    ctx.fillStyle = '#ebd698';
    ctx.fillText('Bồ Đoàn', boDoanX, boDoanY + 4);
    ctx.restore();

    // Bảng Nhiệm Vụ góc Đông (x: 1320, y: 300)
    var boardX = (w >= 1600 ? 1320 : 960), boardY = 300;
    ctx.save();
    ctx.fillStyle = 'rgba(10, 10, 10, 0.4)';
    ctx.beginPath();
    ctx.ellipse(boardX, boardY + 14, 26, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#4c2e1b';
    ctx.fillRect(boardX - 25, boardY - 30, 50, 40);
    ctx.strokeStyle = '#a4783c';
    ctx.lineWidth = 2;
    ctx.strokeRect(boardX - 25, boardY - 30, 50, 40);
    ctx.fillStyle = '#e85c32';
    ctx.fillRect(boardX - 18, boardY - 20, 16, 20);
    ctx.fillStyle = '#e5bc3b';
    ctx.fillRect(boardX + 2, boardY - 20, 16, 20);
    ctx.font = '10px sans-serif';
    ctx.fillStyle = '#fcefc7';
    ctx.fillText('Bảng Vụ', boardX, boardY + 28);
    ctx.restore();

    // 3. Đan Đài trung tâm (Pháp trận Bát Quái / Ngũ Hành phát sáng dưới bệ lò)
    var cx = midX, cy = 400;
    var glowPulse = 0.85 + Math.sin(nowSec * 1.8) * 0.15;
    var auraGrad = ctx.createRadialGradient(cx, cy, 30, cx, cy, 140);
    auraGrad.addColorStop(0, 'rgba(235, 120, 30, ' + (0.28 * glowPulse).toFixed(3) + ')');
    auraGrad.addColorStop(0.5, 'rgba(180, 80, 20, ' + (0.16 * glowPulse).toFixed(3) + ')');
    auraGrad.addColorStop(1, 'rgba(40, 20, 10, 0)');
    ctx.fillStyle = auraGrad;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 140, 75, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(212, 164, 76, 0.55)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 120, 64, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(180, 110, 40, 0.4)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 96, 50, 0, 0, Math.PI * 2);
    ctx.stroke();

    var elemColors = ['#e8a838', '#58ba68', '#4aa8e8', '#e85538', '#c49058'];
    for (var ei = 0; ei < 5; ei++) {
      var ea = (ei * 2 * Math.PI / 5) - Math.PI / 2;
      var ex = cx + Math.cos(ea) * 108;
      var ey = cy + Math.sin(ea) * 58;
      ctx.fillStyle = elemColors[ei];
      ctx.beginPath();
      ctx.arc(ex, ey, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  function drawDanLoProcedural(ctx, x, y, w, h, feetX, feetY, isBurning) {
    var nowSec = performance.now() / 1000;
    ctx.save();

    var cx = feetX || (x + w / 2);
    var cy = feetY || (y + h);

    // 1. Bóng đổ tiếp đất mềm nướng hình ellipse (DANLO-DESIGN §3)
    ctx.fillStyle = 'rgba(10, 15, 10, 0.45)';
    ctx.beginPath();
    ctx.ellipse(cx + 4, cy + 3, 75, 20, 0, 0, Math.PI * 2);
    ctx.fill();

    // Quầng sáng ấm dưới chân lò khi đang cháy
    if (isBurning) {
      var pulse = 0.8 + Math.sin(nowSec * 5) * 0.2;
      var fireGlow = ctx.createRadialGradient(cx, cy, 10, cx, cy, 95);
      fireGlow.addColorStop(0, 'rgba(255, 140, 40, ' + (0.55 * pulse).toFixed(3) + ')');
      fireGlow.addColorStop(0.6, 'rgba(230, 70, 20, ' + (0.25 * pulse).toFixed(3) + ')');
      fireGlow.addColorStop(1, 'rgba(200, 50, 10, 0)');
      ctx.fillStyle = fireGlow;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 95, 32, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. Bệ đá tròn (Stone Dais): Bệ đá xám khớp nền môn phái (#9a9a94)
    var daisGrad = ctx.createLinearGradient(cx - 70, cy - 24, cx + 70, cy + 4);
    daisGrad.addColorStop(0, '#5a5a54');
    daisGrad.addColorStop(0.5, '#8e8e86');
    daisGrad.addColorStop(1, '#4e4e48');
    ctx.fillStyle = daisGrad;
    ctx.beginPath();
    ctx.ellipse(cx, cy - 4, 68, 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#aaaaa0';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 3. Ba chân thú vững chãi (Tripod Beast Legs)
    var legGrad = ctx.createLinearGradient(cx - 50, cy - 70, cx + 50, cy);
    legGrad.addColorStop(0, '#4a341b');
    legGrad.addColorStop(0.5, '#7a572d');
    legGrad.addColorStop(1, '#3b2812');
    ctx.fillStyle = legGrad;
    ctx.strokeStyle = '#946f3d';
    ctx.lineWidth = 1.8;

    // Chân trái
    ctx.beginPath();
    ctx.moveTo(cx - 42, cy - 75);
    ctx.quadraticCurveTo(cx - 58, cy - 40, cx - 48, cy - 12);
    ctx.lineTo(cx - 36, cy - 12);
    ctx.quadraticCurveTo(cx - 42, cy - 45, cx - 28, cy - 70);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Chân phải
    ctx.beginPath();
    ctx.moveTo(cx + 42, cy - 75);
    ctx.quadraticCurveTo(cx + 58, cy - 40, cx + 48, cy - 12);
    ctx.lineTo(cx + 36, cy - 12);
    ctx.quadraticCurveTo(cx + 42, cy - 45, cx + 28, cy - 70);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Chân giữa (ở trước)
    ctx.beginPath();
    ctx.moveTo(cx - 10, cy - 70);
    ctx.quadraticCurveTo(cx - 14, cy - 35, cx - 8, cy - 8);
    ctx.lineTo(cx + 8, cy - 8);
    ctx.quadraticCurveTo(cx + 14, cy - 35, cx + 10, cy - 70);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 4. Thân Đỉnh Đồng (Belly of Cauldron): Đồng cổ #6b4f2a - #8a6b3a
    var bellyY = cy - 90;
    var bellyGrad = ctx.createRadialGradient(cx - 16, bellyY - 14, 12, cx, bellyY, 68);
    bellyGrad.addColorStop(0, '#b8894d');
    bellyGrad.addColorStop(0.45, '#7d582c');
    bellyGrad.addColorStop(0.85, '#523819');
    bellyGrad.addColorStop(1, '#38240d');
    ctx.fillStyle = bellyGrad;
    ctx.beginPath();
    ctx.ellipse(cx, bellyY, 62, 46, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#cda158';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Họa tiết gỉ đồng xanh nhạt (#5f7d6b) và hoa văn thao thiết ở bụng lò
    ctx.strokeStyle = 'rgba(95, 125, 107, 0.65)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx - 24, bellyY + 4, 14, 0, Math.PI * 1.4);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 24, bellyY + 4, 14, Math.PI * 0.6, Math.PI * 2);
    ctx.stroke();

    // Vành đồng sáng ở vai miệng lò
    var rimGrad = ctx.createLinearGradient(cx - 55, bellyY - 35, cx + 55, bellyY - 35);
    rimGrad.addColorStop(0, '#66451e');
    rimGrad.addColorStop(0.5, '#e0b467');
    rimGrad.addColorStop(1, '#5c3d18');
    ctx.fillStyle = rimGrad;
    ctx.beginPath();
    ctx.ellipse(cx, bellyY - 36, 54, 14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffd782';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 5. Hai quai vòng hai bên vai lò
    ctx.strokeStyle = '#b08444';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(cx - 62, bellyY - 26, 16, Math.PI * 0.6, Math.PI * 1.8);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 62, bellyY - 26, 16, -Math.PI * 0.8, Math.PI * 0.4);
    ctx.stroke();

    // 6. Nắp vòm (Tiered Dome Lid)
    var lidY = bellyY - 48;
    var lidGrad = ctx.createRadialGradient(cx - 10, lidY - 16, 8, cx, lidY, 44);
    lidGrad.addColorStop(0, '#b8894d');
    lidGrad.addColorStop(0.6, '#6e4c23');
    lidGrad.addColorStop(1, '#422c12');
    ctx.fillStyle = lidGrad;
    ctx.beginPath();
    ctx.ellipse(cx, lidY, 44, 22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#cda158';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Núm nắp hình linh thú / kỳ lân nhỏ
    ctx.fillStyle = '#dfaf5b';
    ctx.beginPath();
    ctx.ellipse(cx, lidY - 22, 10, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffe49e';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Khe thoát khói trên nắp
    ctx.fillStyle = isBurning ? '#ffaa33' : '#221508';
    ctx.beginPath(); ctx.ellipse(cx - 18, lidY - 6, 6, 2.5, -0.2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(cx + 18, lidY - 6, 6, 2.5, 0.2, 0, Math.PI * 2); ctx.fill();

    // 7. Hiệu ứng ngọn lửa và khói khi đang cháy (Burning State)
    if (isBurning) {
      var fTime = nowSec * 7;
      for (var fi = 0; fi < 5; fi++) {
        var fx = cx + (fi - 2) * 20;
        var fH = 26 + Math.sin(fTime + fi * 1.5) * 12;
        var fGrad = ctx.createLinearGradient(fx, bellyY + 20, fx, bellyY + 20 - fH);
        fGrad.addColorStop(0, 'rgba(255, 60, 10, 0.9)');
        fGrad.addColorStop(0.5, 'rgba(255, 170, 30, 0.85)');
        fGrad.addColorStop(1, 'rgba(255, 240, 120, 0)');
        ctx.fillStyle = fGrad;
        ctx.beginPath();
        ctx.moveTo(fx - 12, bellyY + 16);
        ctx.quadraticCurveTo(fx + Math.sin(fTime + fi) * 6, bellyY + 16 - fH * 0.6, fx, bellyY + 16 - fH);
        ctx.quadraticCurveTo(fx - Math.sin(fTime + fi) * 6, bellyY + 16 - fH * 0.6, fx + 12, bellyY + 16);
        ctx.closePath();
        ctx.fill();
      }

      for (var si = 0; si < 3; si++) {
        var sx = cx + (si - 1) * 14 + Math.sin(nowSec * 2 + si) * 8;
        var sy = lidY - 26 - (nowSec * 28 + si * 18) % 45;
        var sAlpha = Math.max(0, 0.5 - (lidY - 26 - sy) / 45);
        ctx.fillStyle = 'rgba(220, 200, 240, ' + sAlpha.toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(sx, sy, 7 + (lidY - 26 - sy) * 0.25, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  // MAPLIVE 2026-12-26 (sprite-forge/generate2dmap: living map): lớp sống
  // động theo từng map — hạt xác định theo thời gian (không trạng thái,
  // không cấp phát mỗi khung), cuộn quanh khung nhìn, rẻ cho điện thoại.
  // kind: leaf/petal rơi xoay, spore/firefly bay lượn, snow, ember bay lên,
  // sand vệt ngang, ash, dust, sparkle nhấp nháy; mist = dải sương trôi.
  var MAP_AMBIENCE = {
    'mieu_hoang':     { mist: 'rgba(235,242,230,', kinds: [['leaf', 'rgba(120,170,90,', 26], ['firefly', 'rgba(255,240,170,', 12]] },
    'rung-doc':       { mist: 'rgba(200,240,220,', kinds: [['spore', 'rgba(140,255,210,', 34], ['leaf', 'rgba(80,160,110,', 16]] },
    'tong-mon':       { mist: 'rgba(245,240,230,', kinds: [['petal', 'rgba(255,205,220,', 30], ['firefly', 'rgba(255,240,190,', 10]] },
    'dai-dien':       { mist: null, kinds: [['dust', 'rgba(255,225,160,', 36]] },
    'son-coc':        { mist: 'rgba(225,245,250,', kinds: [['sparkle', 'rgba(160,230,255,', 26], ['leaf', 'rgba(110,180,120,', 14]] },
    'dai-truyen-tong':{ mist: 'rgba(240,248,255,', kinds: [['sparkle', 'rgba(140,235,255,', 30], ['dust', 'rgba(220,245,255,', 16]] },
    'ho-bang':        { mist: 'rgba(240,250,255,', kinds: [['snow', 'rgba(255,255,255,', 55]] },
    'mo-lua':         { mist: 'rgba(120,80,70,', kinds: [['ember', 'rgba(255,150,60,', 40], ['ash', 'rgba(90,85,85,', 18]] },
    'hoang-mac':      { mist: 'rgba(245,225,180,', kinds: [['sand', 'rgba(235,205,150,', 40]] },
    'kiem-trung':     { mist: 'rgba(210,215,225,', kinds: [['ash', 'rgba(170,175,185,', 34], ['sparkle', 'rgba(210,230,255,', 12]] },
    // Thích ứng deploy: các map cây nguồn chưa có (Tây Lương tuyết, Đỉnh
    // Tiên Môn, Ruộng Linh Mễ, Phòng Luyện Đan trong nhà, Bí Cảnh Vô Hạn).
    'tay-luong':      { mist: 'rgba(240,248,255,', kinds: [['snow', 'rgba(255,255,255,', 40]] },
    'dinh-tien-mon':  { mist: 'rgba(240,248,255,', kinds: [['sparkle', 'rgba(170,230,255,', 26], ['dust', 'rgba(230,245,255,', 14]] },
    'ruong-linh-me':  { mist: 'rgba(240,250,225,', kinds: [['leaf', 'rgba(150,200,110,', 18], ['firefly', 'rgba(255,245,180,', 10]] },
    'phong-luyen-dan':{ mist: null, kinds: [['dust', 'rgba(255,215,160,', 30], ['ember', 'rgba(255,160,80,', 12]] },
    'bi-canh-vo-han': { mist: 'rgba(120,130,160,', kinds: [['dust', 'rgba(190,205,235,', 30], ['sparkle', 'rgba(150,220,255,', 14]] },
    'vinh-ngu-dinh':  { mist: 'rgba(235,248,250,', kinds: [['sparkle', 'rgba(190,240,255,', 22], ['petal', 'rgba(255,215,230,', 14], ['firefly', 'rgba(255,240,190,', 8]] }
  };
  function ambRand(i, salt) {
    var x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
    return x - Math.floor(x);
  }
  function drawMapAmbience(nowSec, foreground) {
    var cfg = MAP_AMBIENCE[currentMapId] || MAP_AMBIENCE[mapData && mapData.id];
    if (!cfg) return;
    var density = currentQuality === 'thap' ? 0.4 : (currentQuality === 'trung' ? 0.7 : 1);
    var vx = camera.x - 80, vy = camera.y - 80;
    var vw = camera.viewportW + 160, vh = camera.viewportH + 160;
    ctx.save();
    if (!foreground && cfg.mist) {
      for (var mi = 0; mi < 5; mi++) {
        var mSpeed = 6 + mi * 3;
        var mx = vx + ((ambRand(mi, 7) * vw + nowSec * mSpeed) % (vw + 420)) - 210;
        var my = vy + ambRand(mi, 8) * vh + Math.sin(nowSec * 0.12 + mi * 1.7) * 14;
        ctx.fillStyle = cfg.mist + (0.05 + 0.02 * Math.sin(nowSec * 0.2 + mi * 2.1)).toFixed(3) + ')';
        ctx.beginPath();
        ctx.ellipse(mx, my, 190 + mi * 36, 34 + mi * 7, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (foreground) {
      for (var ki = 0; ki < cfg.kinds.length; ki++) {
        var kind = cfg.kinds[ki][0], color = cfg.kinds[ki][1];
        var count = Math.max(4, Math.round(cfg.kinds[ki][2] * density));
        for (var i = 0; i < count; i++) {
          var seed = ki * 1000 + i;
          var r1 = ambRand(seed, 1), r2 = ambRand(seed, 2), r3 = ambRand(seed, 3), r4 = ambRand(seed, 4);
          var px, py, size = 2 + r3 * 3, alpha = 0.35 + r4 * 0.45, rot = 0;
          if (kind === 'leaf' || kind === 'petal') {
            var fall = 16 + r3 * 20;
            px = vx + ((r1 * vw + nowSec * (8 + r4 * 10) + Math.sin(nowSec * 0.9 + seed) * 22) % vw);
            py = vy + ((r2 * vh + nowSec * fall) % vh);
            rot = nowSec * (0.6 + r4) + seed; size = 5 + r3 * 5;
          } else if (kind === 'snow') {
            px = vx + ((r1 * vw + nowSec * 12 + Math.sin(nowSec * 0.7 + seed * 1.3) * 18) % vw);
            py = vy + ((r2 * vh + nowSec * (22 + r3 * 26)) % vh);
            size = 2.2 + r3 * 3.4; alpha = 0.55 + r4 * 0.45;
          } else if (kind === 'ember') {
            px = vx + ((r1 * vw + Math.sin(nowSec * 1.6 + seed * 2.1) * 16) % vw);
            py = vy + vh - ((r2 * vh + nowSec * (26 + r3 * 34)) % vh);
            size = 2 + r3 * 3; alpha = 0.45 + 0.4 * Math.abs(Math.sin(nowSec * 2.4 + seed));
          } else if (kind === 'sand') {
            px = vx + ((r1 * vw + nowSec * (90 + r3 * 90)) % vw);
            py = vy + r2 * vh + Math.sin(nowSec * 1.1 + seed) * 8;
            size = 10 + r3 * 22; alpha = 0.10 + r4 * 0.16;
          } else if (kind === 'ash') {
            px = vx + ((r1 * vw + nowSec * 7 + Math.sin(nowSec * 0.5 + seed) * 14) % vw);
            py = vy + ((r2 * vh + nowSec * (9 + r3 * 12)) % vh);
            size = 1.5 + r3 * 2.4; alpha = 0.3 + r4 * 0.4;
          } else { // firefly/spore/dust/sparkle: bay lượn tại chỗ, nhấp nháy
            px = vx + r1 * vw + Math.sin(nowSec * (0.25 + r3 * 0.4) + seed * 1.9) * 34;
            py = vy + r2 * vh + Math.cos(nowSec * (0.2 + r4 * 0.35) + seed * 2.7) * 24;
            alpha = 0.15 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(nowSec * (1 + r4 * 1.6) + seed * 3.1), 2);
            size = kind === 'dust' ? 1.6 + r3 * 2 : 2.6 + r3 * 3.2;
          }
          ctx.fillStyle = color + alpha.toFixed(3) + ')';
          ctx.beginPath();
          if (kind === 'leaf' || kind === 'petal') {
            ctx.ellipse(px, py, size, size * 0.55, rot, 0, Math.PI * 2);
          } else if (kind === 'sand') {
            ctx.ellipse(px, py, size, 1.1, 0, 0, Math.PI * 2);
          } else {
            ctx.arc(px, py, size, 0, Math.PI * 2);
          }
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  // REALMAP 2026-12-26: bóng đổ mềm theo hình vật + AO chân vật + cây uốn cong
  // theo gió (gốc cố định, ngọn cong dần) cho cây/vật/nhà ngồi thật trên đất.
  var standeeShadowCache = {};
  var monsterShadowCache = {};
  function getStandeeShadow(img, key) {
    if (standeeShadowCache[key]) return standeeShadowCache[key];
    if (!img || !img.naturalWidth) return null;
    var sw = Math.max(24, Math.min(128, Math.round(img.naturalWidth / 4)));
    var sh = Math.max(24, Math.round(sw * img.naturalHeight / img.naturalWidth));
    var c = document.createElement('canvas'); c.width = sw; c.height = sh;
    var g = c.getContext('2d');
    g.drawImage(img, 0, 0, sw, sh);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = 'rgb(8,14,10)';
    g.fillRect(0, 0, sw, sh);
    g.globalCompositeOperation = 'destination-out';
    var grad = g.createLinearGradient(0, 0, 0, sh);
    grad.addColorStop(0, 'rgba(0,0,0,0.85)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.35)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, sw, sh);
    standeeShadowCache[key] = c;
    return c;
  }
  function drawStandeeReal(std, sImg) {
    var natW = sImg.naturalWidth, natH = sImg.naturalHeight;
    var dw = natW > 0 ? std.h * natW / natH : std.w;
    var cx = std.x + std.w / 2;
    var dx = cx - dw / 2;
    var dy = std.baseY - std.h;
    var asset = std.asset || '';
    var isPortal = /portal/.test(asset);
    if (!isPortal && currentQuality !== 'thap') {
      var shadow = getStandeeShadow(sImg, asset || std.id);
      if (shadow) {
        ctx.save();
        ctx.globalAlpha = /temple|dai-dien|thap/.test(asset) ? 0.34 : 0.30;
        ctx.translate(cx, std.baseY + 2);
        ctx.transform(1, 0, -0.38, 0.30, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(shadow, -dw / 2, -std.h, dw, std.h);
        ctx.restore();
      }
    }
    ctx.save();
    var aoW = Math.max(26, dw * (/pine|bamboo|twisted/.test(asset) ? 0.42 : 0.78));
    ctx.translate(cx, std.baseY + 3);
    ctx.scale(1, 0.30);
    var ao = ctx.createRadialGradient(0, 0, aoW * 0.12, 0, 0, aoW / 2);
    ao.addColorStop(0, isPortal ? 'rgba(90,40,160,0.40)' : 'rgba(6,12,8,0.42)');
    ao.addColorStop(0.65, isPortal ? 'rgba(90,40,160,0.16)' : 'rgba(6,12,8,0.18)');
    ao.addColorStop(1, 'rgba(6,12,8,0)');
    ctx.fillStyle = ao;
    ctx.beginPath(); ctx.arc(0, 0, aoW / 2, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    var swayable = /pine|bamboo|broadleaf|giant-tree|twisted|bush/.test(asset);
    if (swayable && currentQuality !== 'thap' && natH > 0) {
      var t = performance.now() / 1000;
      var phase = std.x * 0.013 + std.y * 0.007;
      var ampMul = /bamboo/.test(asset) ? 1.7 : (/bush/.test(asset) ? 0.45 : 1);
      var amp = (Math.sin(t * 0.85 + phase) * 0.013 + Math.sin(t * 2.25 + phase * 1.7) * 0.005) * std.h * ampMul;
      var slices = currentQuality === 'trung' ? 7 : 11;
      var srcSlice = natH / slices, dstSlice = std.h / slices;
      for (var i = 0; i < slices; i++) {
        var f = 1 - (i + 0.5) / slices;
        var off = amp * f * f;
        ctx.drawImage(sImg, 0, i * srcSlice, natW, srcSlice + 1,
          dx + off, dy + i * dstSlice, dw, dstSlice + 1);
      }
    } else {
      ctx.drawImage(sImg, dx, dy, dw, std.h);
    }
  }
  var MAP_GRADE = {
    'mieu_hoang': 'rgba(70,95,55,0.10)', 'rung-doc': 'rgba(35,95,60,0.13)',
    'tong-mon': 'rgba(255,225,185,0.08)', 'dai-dien': 'rgba(255,205,140,0.10)',
    'son-coc': 'rgba(150,215,235,0.09)', 'dai-truyen-tong': 'rgba(150,220,255,0.10)',
    'ho-bang': 'rgba(185,225,255,0.12)', 'mo-lua': 'rgba(255,120,60,0.11)',
    'hoang-mac': 'rgba(255,205,130,0.12)', 'kiem-trung': 'rgba(165,180,205,0.11)',
    'tay-luong': 'rgba(195,225,255,0.10)', 'dinh-tien-mon': 'rgba(170,225,255,0.10)',
    'ruong-linh-me': 'rgba(220,245,180,0.09)', 'phong-luyen-dan': 'rgba(255,190,120,0.10)',
    'bi-canh-vo-han': 'rgba(120,140,200,0.12)', 'vinh-ngu-dinh': 'rgba(150,225,235,0.10)'
  };
  function drawMapGrade() {
    if (currentQuality === 'thap') return;
    var tint = MAP_GRADE[currentMapId];
    ctx.save();
    if (tint) {
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = tint;
      ctx.fillRect(camera.x, camera.y, camera.viewportW, camera.viewportH);
      ctx.globalCompositeOperation = 'source-over';
    }
    var cxg = camera.x + camera.viewportW / 2, cyg = camera.y + camera.viewportH / 2;
    var rg = Math.hypot(camera.viewportW, camera.viewportH) / 2;
    var vg = ctx.createRadialGradient(cxg, cyg, rg * 0.55, cxg, cyg, rg);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(5,10,8,0.20)');
    ctx.fillStyle = vg;
    ctx.fillRect(camera.x, camera.y, camera.viewportW, camera.viewportH);
    ctx.restore();
  }


  // WATERREAL 2026-12-26: thác đổ, hồ gợn sóng, suối chảy có bọt và tia sáng.
  function drawFlowingWater(nowSec) {
    if (currentQuality === 'thap') return;
    ctx.save();
    if (currentMapId === 'son-coc') {
      // Thác khu gốc (đã dời +384,+256)
      ctx.save(); ctx.beginPath(); ctx.rect(548, 350, 118, 292); ctx.clip();
      for (var wi = 0; wi < 34; wi++) {
        var wx = 552 + (wi * 37 % 110), speed = 150 + (wi % 5) * 34;
        var wy = 345 + ((wi * 83 + nowSec * speed) % 305);
        ctx.strokeStyle = wi % 4 ? 'rgba(225,250,255,0.55)' : 'rgba(140,220,240,0.65)';
        ctx.lineWidth = wi % 4 ? 1.6 : 3;
        ctx.beginPath(); ctx.moveTo(wx, wy); ctx.quadraticCurveTo(wx + Math.sin(nowSec * 3 + wi) * 2, wy + 24, wx, wy + 48); ctx.stroke();
      }
      ctx.restore();
      // Hồ dưới thác: sóng lan + vệt sáng trôi
      ctx.save(); ctx.beginPath(); ctx.ellipse(714, 696, 188, 92, 0, 0, Math.PI * 2); ctx.clip();
      for (var ri = 0; ri < 18; ri++) {
        var rp = (nowSec * 0.16 + ri / 18) % 1;
        ctx.strokeStyle = 'rgba(235,255,255,' + ((1 - rp) * 0.42).toFixed(3) + ')'; ctx.lineWidth = 1.7;
        ctx.beginPath(); ctx.ellipse(612, 650, 18 + rp * 150, 7 + rp * 58, 0, 0, Math.PI * 2); ctx.stroke();
      }
      for (var ci = 0; ci < 26; ci++) {
        var cx2 = 545 + ((ci * 97 + nowSec * (13 + ci % 4 * 5)) % 340);
        var cy2 = 625 + (ci * 53 % 135) + Math.sin(nowSec * 1.7 + ci) * 3;
        ctx.strokeStyle = 'rgba(255,255,255,0.38)'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(cx2, cy2); ctx.quadraticCurveTo(cx2 + 14, cy2 - 4, cx2 + 30, cy2); ctx.stroke();
      }
      ctx.restore();
      // Bọt chân thác
      for (var fi = 0; fi < 26; fi++) {
        var fp = (nowSec * 0.85 + fi / 26) % 1;
        ctx.fillStyle = 'rgba(255,255,255,' + ((1 - fp) * 0.75).toFixed(3) + ')';
        ctx.beginPath(); ctx.arc(565 + (fi * 41 % 105) + Math.sin(fi * 7 + nowSec * 4) * 5, 642 + fp * 28, 2 + fp * 5, 0, Math.PI * 2); ctx.fill();
      }
      // Suối vành tây chảy xuống nam
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(72,166,190,0.72)'; ctx.lineWidth = 34;
      ctx.beginPath(); ctx.moveTo(205, 820); ctx.bezierCurveTo(120, 930, 250, 1010, 170, 1130); ctx.bezierCurveTo(130, 1190, 210, 1240, 300, 1280); ctx.stroke();
      ctx.strokeStyle = 'rgba(190,245,255,0.75)'; ctx.lineWidth = 3; ctx.setLineDash([18, 26]); ctx.lineDashOffset = -nowSec * 95;
      ctx.beginPath(); ctx.moveTo(205, 820); ctx.bezierCurveTo(120, 930, 250, 1010, 170, 1130); ctx.bezierCurveTo(130, 1190, 210, 1240, 300, 1280); ctx.stroke();
      ctx.setLineDash([]);
    }
    if (currentMapId === 'tong-mon') {
      ctx.save(); ctx.beginPath(); ctx.ellipse(1410, 475, 158, 142, 0, 0, Math.PI * 2); ctx.clip();
      for (var ti = 0; ti < 16; ti++) {
        var tp = (nowSec * 0.13 + ti / 16) % 1;
        ctx.strokeStyle = 'rgba(230,255,255,' + ((1 - tp) * 0.36).toFixed(3) + ')'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.ellipse(1360, 455, 14 + tp * 135, 10 + tp * 105, 0, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // VINHDEP 2026-12-26: tranh thủy mặc map-vinh-ngu-dinh-bg.jpg làm nền
  // chính; lớp động phủ trên tranh chỉ gồm gợn sóng/vệt sáng/cá nhảy ở
  // mặt nước trống (tránh cầu/sàn/thuyền trong tranh). Tranh chưa nạp
  // xong thì lùi nền thủ tục cũ bên dưới.
  function drawVinhNguDinhBg(nowSec, bgImg) {
    var t = nowSec || 0;
    if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
      ctx.save();
      ctx.drawImage(bgImg, 0, 0, 1920, 1280);
      var deckRects = [[390, 595, 115, 405], [910, 585, 105, 285], [1420, 615, 105, 390], [760, 830, 400, 325], [610, 960, 190, 150], [1140, 1000, 190, 190]];
      function inDeck(x, y) {
        for (var d = 0; d < deckRects.length; d++) {
          var r = deckRects[d];
          if (x > r[0] && x < r[0] + r[2] && y > r[1] && y < r[1] + r[3]) return true;
        }
        return false;
      }
      // Vệt sáng trôi + gợn sóng lan trên mặt vịnh
      for (var ci = 0; ci < 80; ci++) {
        var cx = (ci * 211 + t * (10 + ci % 5 * 4)) % 1980 - 30;
        var cy = 700 + (ci * 137 % 540) + Math.sin(t * 1.4 + ci) * 3;
        if (inDeck(cx, cy)) continue;
        ctx.strokeStyle = 'rgba(255,255,255,' + (0.13 + (ci % 4) * 0.06).toFixed(2) + ')';
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(cx, cy);
        ctx.quadraticCurveTo(cx + 16, cy - 4, cx + 34, cy); ctx.stroke();
      }
      for (var ri = 0; ri < 14; ri++) {
        var rx = 150 + (ri * 263 % 1650), ry = 730 + (ri * 191 % 500);
        if (inDeck(rx, ry)) continue;
        var rp = (t * 0.14 + ri / 14) % 1;
        ctx.strokeStyle = 'rgba(240,255,255,' + ((1 - rp) * 0.38).toFixed(3) + ')'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.ellipse(rx, ry, 12 + rp * 62, 5 + rp * 24, 0, 0, Math.PI * 2); ctx.stroke();
      }
      // Cá nhảy ở vùng nước trống (giữa có cá vàng — bảo vật)
      var jumpSpots = [[590, 990], [1320, 920], [480, 1160]];
      for (var fj = 0; fj < 3; fj++) {
        var fp = (t * 0.11 + fj * 0.37) % 1;
        if (fp < 0.16) {
          var fx = jumpSpots[fj][0], fy = jumpSpots[fj][1];
          var fa = fp / 0.16, fxx = fx + (fa - 0.5) * 90, fyy = fy - Math.sin(fa * Math.PI) * 46;
          ctx.save(); ctx.translate(fxx, fyy); ctx.rotate((fa - 0.5) * 1.5);
          ctx.fillStyle = fj === 1 ? '#f2c94c' : '#d9eef2';
          ctx.beginPath(); ctx.ellipse(0, 0, 15, 5.5, 0, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.moveTo(-13, 0); ctx.lineTo(-22, -7); ctx.lineTo(-22, 7); ctx.closePath(); ctx.fill();
          ctx.restore();
          ctx.fillStyle = 'rgba(255,255,255,0.7)';
          for (var fb = 0; fb < 6; fb++) {
            ctx.beginPath(); ctx.arc(fx + (fb - 2.5) * 9, fy + 4 + (fb % 3) * 3, 2 + fb % 3, 0, Math.PI * 2); ctx.fill();
          }
        }
      }
      ctx.restore();
      return;
    }
    function shoreY(x) { return 600 + 110 * Math.sin(x / 380 + 0.6); }
    function rnd(i, salt) { var v = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453; return v - Math.floor(v); }
    ctx.save();
    // Mặt vịnh: gradient sâu dần về nam + vệt sáng trôi + gợn sóng lan
    var wg = ctx.createLinearGradient(0, 380, 0, 1280);
    wg.addColorStop(0, '#7fc4c9'); wg.addColorStop(0.45, '#4f9db4'); wg.addColorStop(1, '#2f728f');
    ctx.fillStyle = wg; ctx.fillRect(0, 0, 1920, 1280);
    for (var ci = 0; ci < 90; ci++) {
      var cx = (ci * 211 + t * (10 + ci % 5 * 4)) % 1980 - 30;
      var cy = 470 + (ci * 137 % 780) + Math.sin(t * 1.4 + ci) * 3;
      if (cy < shoreY(cx) + 14) continue;
      ctx.strokeStyle = 'rgba(255,255,255,' + (0.14 + (ci % 4) * 0.07).toFixed(2) + ')';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(cx + 16, cy - 4, cx + 34, cy); ctx.stroke();
    }
    for (var ri = 0; ri < 14; ri++) {
      var rx = 180 + (ri * 263 % 1600), ry = 700 + (ri * 191 % 520);
      var rp = (t * 0.14 + ri / 14) % 1;
      ctx.strokeStyle = 'rgba(240,255,255,' + ((1 - rp) * 0.4).toFixed(3) + ')'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.ellipse(rx, ry, 12 + rp * 62, 5 + rp * 24, 0, 0, Math.PI * 2); ctx.stroke();
    }
    // Cá nhảy: cung parabol + bọt nước, chu kỳ tất định
    for (var fj = 0; fj < 3; fj++) {
      var fp = (t * 0.11 + fj * 0.37) % 1;
      if (fp < 0.16) {
        var fx = 420 + fj * 520, fy = 900 + fj * 110;
        var fa = fp / 0.16, fxx = fx + (fa - 0.5) * 90, fyy = fy - Math.sin(fa * Math.PI) * 46;
        ctx.save(); ctx.translate(fxx, fyy); ctx.rotate((fa - 0.5) * 1.5);
        ctx.fillStyle = fj === 1 ? '#f2c94c' : '#bfe3ea';
        ctx.beginPath(); ctx.ellipse(0, 0, 15, 5.5, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.moveTo(-13, 0); ctx.lineTo(-22, -7); ctx.lineTo(-22, 7); ctx.closePath(); ctx.fill();
        ctx.restore();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        for (var fb = 0; fb < 6; fb++) {
          ctx.beginPath(); ctx.arc(fx + (fb - 2.5) * 9, fy + 4 + (fb % 3) * 3, 2 + fb % 3, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    // Sen: lá + hoa trên mặt nước
    for (var li = 0; li < 26; li++) {
      var lx = 120 + rnd(li, 21) * 1680, ly = 760 + rnd(li, 22) * 460;
      if (lx > 730 && lx < 1190 && ly > 870 && ly < 1120) continue;
      ctx.fillStyle = li % 3 ? 'rgba(62,140,84,0.85)' : 'rgba(84,165,96,0.85)';
      ctx.beginPath(); ctx.ellipse(lx, ly + Math.sin(t * 1.2 + li) * 2, 20 + rnd(li, 23) * 16, 8 + rnd(li, 24) * 6, rnd(li, 25), 0, Math.PI * 2); ctx.fill();
      if (li % 4 === 0) {
        ctx.fillStyle = '#f6b8cd';
        for (var pt = 0; pt < 5; pt++) {
          var pa = pt / 5 * Math.PI * 2 + li;
          ctx.beginPath(); ctx.ellipse(lx + Math.cos(pa) * 6, ly - 6 + Math.sin(pa) * 3, 6, 3.4, pa, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = '#f7d154'; ctx.beginPath(); ctx.arc(lx, ly - 6, 3, 0, Math.PI * 2); ctx.fill();
      }
    }
    // Bờ đất phía bắc + dải cát + cỏ/hoa
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(1920, 0);
    for (var bx = 1920; bx >= 0; bx -= 40) ctx.lineTo(bx, shoreY(bx));
    ctx.closePath();
    var lg = ctx.createLinearGradient(0, 0, 0, 720);
    lg.addColorStop(0, '#8db573'); lg.addColorStop(0.7, '#74995e'); lg.addColorStop(1, '#a8b878');
    ctx.fillStyle = lg; ctx.fill();
    ctx.beginPath();
    for (var sx2 = 0; sx2 <= 1920; sx2 += 40) { var sy2 = shoreY(sx2); if (sx2 === 0) ctx.moveTo(sx2, sy2 - 26); else ctx.lineTo(sx2, sy2 - 26); }
    for (var sx3 = 1920; sx3 >= 0; sx3 -= 40) ctx.lineTo(sx3, shoreY(sx3) + 16);
    ctx.closePath(); ctx.fillStyle = 'rgba(232,214,164,0.92)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 3;
    ctx.beginPath();
    for (var sx4 = 0; sx4 <= 1920; sx4 += 40) {
      var sy4 = shoreY(sx4) + 14 + Math.sin(t * 1.8 + sx4 * 0.02) * 4;
      if (sx4 === 0) ctx.moveTo(sx4, sy4); else ctx.lineTo(sx4, sy4);
    }
    ctx.stroke();
    for (var gi = 0; gi < 520; gi++) {
      var gx = rnd(gi, 31) * 1920, gy = rnd(gi, 32) * 640;
      if (gy > shoreY(gx) - 34) continue;
      if (gi % 19 === 0) { ctx.fillStyle = gi % 38 ? '#f6c9d8' : '#fff0a8'; ctx.beginPath(); ctx.arc(gx, gy, 2.4, 0, Math.PI * 2); ctx.fill(); }
      else {
        ctx.strokeStyle = 'rgba(40,90,44,0.5)'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(gx, gy);
        ctx.quadraticCurveTo(gx + Math.sin(t * 1.5 + gi) * 3, gy - 7, gx + Math.sin(t + gi) * 5, gy - 13); ctx.stroke();
      }
    }
    // Sậy ven bờ đung đưa
    for (var rd = 0; rd < 90; rd++) {
      var rdx = rnd(rd, 41) * 1920, rdy = shoreY(rdx) + 6 + rnd(rd, 42) * 22;
      var sway = Math.sin(t * 1.6 + rd * 1.7) * 4;
      ctx.strokeStyle = 'rgba(74,128,66,0.85)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(rdx, rdy);
      ctx.quadraticCurveTo(rdx + sway * 0.5, rdy - 22, rdx + sway, rdy - 42 - rnd(rd, 43) * 18); ctx.stroke();
      if (rd % 5 === 0) { ctx.fillStyle = '#8a6a42'; ctx.beginPath(); ctx.ellipse(rdx + sway, rdy - 48, 3, 8, sway * 0.04, 0, Math.PI * 2); ctx.fill(); }
    }
    // Đường đất từ cổng bắc xuống các cầu
    ctx.lineCap = 'round'; ctx.strokeStyle = 'rgba(196,170,118,0.85)'; ctx.lineWidth = 40;
    ctx.beginPath(); ctx.moveTo(960, 0); ctx.bezierCurveTo(950, 220, 960, 420, 960, 560); ctx.stroke();
    ctx.lineWidth = 30;
    ctx.beginPath(); ctx.moveTo(960, 430); ctx.bezierCurveTo(700, 470, 480, 520, 345, 590); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(960, 400); ctx.bezierCurveTo(1220, 420, 1420, 440, 1540, 470); ctx.stroke();
    // Cầu gỗ + sàn đình: ván ngang, cọc, lan can, đèn lồng
    var piers = [
      { x: 300, y: 560, w: 84, h: 320 }, { x: 916, y: 540, w: 88, h: 380 },
      { x: 1496, y: 440, w: 88, h: 470 }, { x: 760, y: 900, w: 400, h: 190 }
    ];
    piers.forEach(function (pr, pi) {
      ctx.fillStyle = 'rgba(20,50,60,0.35)';
      ctx.fillRect(pr.x + 6, pr.y + 10, pr.w, pr.h);
      ctx.fillStyle = pi === 3 ? '#9a7648' : '#8a6a42';
      ctx.fillRect(pr.x, pr.y, pr.w, pr.h);
      ctx.strokeStyle = 'rgba(70,48,26,0.65)'; ctx.lineWidth = 2;
      for (var py = pr.y + 14; py < pr.y + pr.h; py += 26) {
        ctx.beginPath(); ctx.moveTo(pr.x + 3, py); ctx.lineTo(pr.x + pr.w - 3, py); ctx.stroke();
      }
      ctx.strokeStyle = '#6d5230'; ctx.lineWidth = 5;
      ctx.strokeRect(pr.x + 2, pr.y + 2, pr.w - 4, pr.h - 4);
      // Cọc cầu + đèn lồng hai bên
      for (var pp = pr.y + 30; pp < pr.y + pr.h; pp += 110) {
        [pr.x + 8, pr.x + pr.w - 8].forEach(function (pxx) {
          ctx.fillStyle = '#5d4426'; ctx.fillRect(pxx - 3, pp - 26, 6, 30);
          var glow = 0.55 + 0.2 * Math.sin(t * 2.4 + pp);
          ctx.fillStyle = 'rgba(255,190,90,' + glow.toFixed(2) + ')';
          ctx.beginPath(); ctx.arc(pxx, pp - 32, 13, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#e4572e';
          ctx.beginPath(); ctx.ellipse(pxx, pp - 32, 7, 9, 0, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#ffd98a'; ctx.fillRect(pxx - 4, pp - 41, 8, 3); ctx.fillRect(pxx - 4, pp - 26, 8, 3);
        });
      }
    });
    // Thuyền nan neo ven cầu, bob theo sóng
    [[470, 930, 0.4], [1330, 1010, -0.5], [620, 1120, 0.2]].forEach(function (bt, bi) {
      var bob = Math.sin(t * 1.3 + bi * 2.1) * 4;
      ctx.save(); ctx.translate(bt[0], bt[1] + bob); ctx.rotate(bt[2] + Math.sin(t * 0.9 + bi) * 0.03);
      ctx.fillStyle = 'rgba(20,50,60,0.3)';
      ctx.beginPath(); ctx.ellipse(4, 14, 74, 16, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#7a5a34';
      ctx.beginPath(); ctx.moveTo(-78, 0); ctx.quadraticCurveTo(0, 30, 78, 0);
      ctx.quadraticCurveTo(40, -12, 0, -12); ctx.quadraticCurveTo(-40, -12, -78, 0); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#97744a';
      ctx.beginPath(); ctx.ellipse(0, -4, 58, 11, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#5d4426'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(10, -8); ctx.lineTo(52, 16); ctx.stroke();
      ctx.fillStyle = '#c9a86a'; ctx.beginPath(); ctx.ellipse(-26, -10, 16, 8, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    });
    ctx.restore();
  }
  function drawSonCocOuter(nowSec, targetCtx) {
    var g = (targetCtx || ctx).createLinearGradient(0, 0, 1920, 1280);
    g.addColorStop(0, '#8fae72'); g.addColorStop(0.45, '#6f945f'); g.addColorStop(1, '#55784f');
    (targetCtx || ctx).fillStyle = g; (targetCtx || ctx).fillRect(0, 0, 1920, 1280);
    for (var i = 0; i < 260; i++) {
      var x = (i * 173) % 1920, y = (i * 269) % 1280;
      if (x > 350 && x < 1570 && y > 220 && y < 1060) continue;
      (targetCtx || ctx).fillStyle = i % 3 ? 'rgba(52,92,48,0.20)' : 'rgba(205,220,150,0.16)';
      (targetCtx || ctx).beginPath(); (targetCtx || ctx).ellipse(x, y, 28 + i % 45, 10 + i % 18, i * 0.37, 0, Math.PI * 2); (targetCtx || ctx).fill();
    }
    (targetCtx || ctx).strokeStyle = 'rgba(190,165,112,0.75)'; (targetCtx || ctx).lineWidth = 34; (targetCtx || ctx).lineCap = 'round';
    (targetCtx || ctx).beginPath(); (targetCtx || ctx).moveTo(960, 1280); (targetCtx || ctx).bezierCurveTo(920, 1120, 760, 1080, 650, 980); (targetCtx || ctx).stroke();
    (targetCtx || ctx).beginPath(); (targetCtx || ctx).moveTo(384, 640); (targetCtx || ctx).bezierCurveTo(250, 620, 210, 520, 230, 360); (targetCtx || ctx).stroke();
    (targetCtx || ctx).beginPath(); (targetCtx || ctx).moveTo(1536, 640); (targetCtx || ctx).bezierCurveTo(1660, 610, 1690, 500, 1660, 340); (targetCtx || ctx).stroke();
    // Cỏ/hoa/đá nhỏ tất định cho vành ngoài không phẳng
    for (var gi = 0; gi < 520; gi++) {
      var gx = (gi * 197 + 41) % 1920, gy = (gi * 311 + 73) % 1280;
      if (gx > 360 && gx < 1560 && gy > 230 && gy < 1050) continue;
      if (gi % 17 === 0) { (targetCtx || ctx).fillStyle = gi % 34 ? '#f2c6d8' : '#fff0a8'; (targetCtx || ctx).beginPath(); (targetCtx || ctx).arc(gx, gy, 2.4, 0, Math.PI * 2); (targetCtx || ctx).fill(); }
      else if (gi % 23 === 0) { (targetCtx || ctx).fillStyle = 'rgba(120,125,112,0.75)'; (targetCtx || ctx).beginPath(); (targetCtx || ctx).ellipse(gx, gy, 7, 4, gi, 0, Math.PI * 2); (targetCtx || ctx).fill(); }
      else { (targetCtx || ctx).strokeStyle = 'rgba(38,86,42,0.55)'; (targetCtx || ctx).lineWidth = 1.4; (targetCtx || ctx).beginPath(); (targetCtx || ctx).moveTo(gx, gy); (targetCtx || ctx).quadraticCurveTo(gx + Math.sin(nowSec * 1.4 + gi) * 3, gy - 7, gx + Math.sin(nowSec + gi) * 5, gy - 13); (targetCtx || ctx).stroke(); }
    }
  }

  // ============================================================
  // MAPEXPAND 2026-12-26: nền vành Đông/Nam. Tranh gốc vẽ nguyên khổ ở
  // góc tây-bắc (không kéo méo); vành lấy mẫu texture từ chính tranh gốc
  // (mảng đất/cỏ/nước/băng/cát trong map.expand.src) dán chồng lông vũ
  // (feather) vào canvas đệm một lần, rồi vẽ đường mòn nối lõi, feature
  // theo chủ đề (hồ/hồ băng/hồ dung nham/ốc đảo/vết kiếm/ruộng/sân đá/
  // cầu gỗ), chi tiết mặt đất tất định và viền biên ngoài. Khớp nối lõi
  // được làm mờ bằng dải texture alpha dần + đường mòn vắt qua seam.
  // ============================================================
  var expandBgCache = {};

  function expandRngE(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildExpandBg(map, img) {
    var ex = map.expand;
    var W = map.width, H = map.height, coreW = ex.coreW, coreH = ex.coreH;
    var pal = ex.palette;
    var rnd = expandRngE(ex.seed * 7919 + 13);
    var layer = document.createElement('canvas');
    layer.width = W; layer.height = H;
    var g = layer.getContext('2d');

    // Nền gốc gradient theo chủ đề (dưới lớp texture lấy mẫu).
    var grad = g.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, pal.base); grad.addColorStop(1, pal.base2);
    g.fillStyle = grad; g.fillRect(0, 0, W, H);

    // Mảng texture lông vũ: vẽ crop tranh gốc vào canvas 256 rồi mask
    // radial alpha dần ở mép, dán chồng nhiều lớp => mặt đất vẽ tay liền
    // mạch với tranh lõi thay vì nền phẳng.
    var patch = document.createElement('canvas');
    patch.width = 256; patch.height = 256;
    var pg = patch.getContext('2d');
    var srcScaleX = ex.theme === 'soncoc' ? 1 : img.naturalWidth / coreW;
    var srcScaleY = ex.theme === 'soncoc' ? 1 : img.naturalHeight / coreH;
    function drawPatch(cx, cy, size, srcRects, alpha) {
      var sr = srcRects[Math.floor(rnd() * srcRects.length)];
      var sw = 90 + rnd() * Math.max(60, sr[2] - 120);
      var sh = sw * (0.55 + rnd() * 0.4);
      var sx = sr[0] + rnd() * Math.max(1, sr[2] - sw);
      var sy = sr[1] + rnd() * Math.max(1, sr[3] - sh);
      pg.clearRect(0, 0, 256, 256);
      pg.globalCompositeOperation = 'source-over';
      pg.drawImage(img, sx * srcScaleX, sy * srcScaleY, sw * srcScaleX, sh * srcScaleY, 0, 0, 256, 256);
      pg.globalCompositeOperation = 'destination-in';
      var mg = pg.createRadialGradient(128, 128, 40, 128, 128, 128);
      mg.addColorStop(0, 'rgba(0,0,0,1)'); mg.addColorStop(0.72, 'rgba(0,0,0,0.85)'); mg.addColorStop(1, 'rgba(0,0,0,0)');
      pg.fillStyle = mg; pg.fillRect(0, 0, 256, 256);
      g.save();
      g.globalAlpha = alpha;
      g.translate(cx, cy);
      g.rotate((rnd() - 0.5) * 0.9);
      if (rnd() < 0.5) g.scale(-1, 1);
      g.drawImage(patch, -size / 2, -size * 0.36, size, size * 0.72);
      g.restore();
    }
    function rimPoint() {
      if (rnd() < 0.52) return [coreW - 60 + rnd() * (W - coreW + 60), rnd() * coreH];
      return [rnd() * W, coreH - 60 + rnd() * (H - coreH + 60)];
    }
    var i, p;
    for (i = 0; i < 850; i++) {
      p = rimPoint();
      drawPatch(p[0], p[1], 150 + rnd() * 190, ex.src, 0.34 + rnd() * 0.3);
    }

    // Vịnh: bờ đất đông bắc (texture đất + dải cát + sậy) trên mặt nước.
    if (ex.waterRim) {
      function shoreY(x) { return 672 + 55 * Math.sin((x - 1920) / 420); }
      g.save();
      g.beginPath(); g.moveTo(coreW - 40, 0); g.lineTo(W, 0); g.lineTo(W, shoreY(W));
      for (var bx = W; bx >= coreW - 40; bx -= 40) g.lineTo(bx, shoreY(bx));
      g.closePath(); g.clip();
      var lg = g.createLinearGradient(0, 0, 0, 760);
      lg.addColorStop(0, '#8db573'); lg.addColorStop(0.75, '#74995e'); lg.addColorStop(1, '#a8b878');
      g.fillStyle = lg; g.fillRect(coreW - 40, 0, W - coreW + 40, 780);
      for (i = 0; i < 260; i++) {
        drawPatch(coreW + rnd() * (W - coreW), rnd() * 700, 180 + rnd() * 200, ex.srcLand || ex.src, 0.4 + rnd() * 0.3);
      }
      g.restore();
      // Dải cát + mép sóng + sậy ven bờ đông.
      g.beginPath();
      for (var sx = coreW - 20; sx <= W; sx += 40) { var sy = shoreY(sx); if (sx === coreW - 20) g.moveTo(sx, sy - 24); else g.lineTo(sx, sy - 24); }
      for (var sx2 = W; sx2 >= coreW - 20; sx2 -= 40) g.lineTo(sx2, shoreY(sx2) + 16);
      g.closePath(); g.fillStyle = 'rgba(226,204,158,0.68)'; g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 3;
      g.beginPath();
      for (var sx3 = coreW - 20; sx3 <= W; sx3 += 40) {
        var sy3 = shoreY(sx3) + 15;
        if (sx3 === coreW - 20) g.moveTo(sx3, sy3); else g.lineTo(sx3, sy3);
      }
      g.stroke();
      for (i = 0; i < 130; i++) {
        var rdx = coreW + rnd() * (W - coreW), rdy = shoreY(rdx) + 4 + rnd() * 22;
        g.strokeStyle = 'rgba(74,128,66,0.85)'; g.lineWidth = 2;
        g.beginPath(); g.moveTo(rdx, rdy);
        g.quadraticCurveTo(rdx + 3, rdy - 22, rdx + (rnd() - 0.5) * 10, rdy - 40 - rnd() * 20); g.stroke();
        if (i % 5 === 0) { g.fillStyle = '#8a6a42'; g.beginPath(); g.ellipse(rdx, rdy - 46, 3, 8, 0, 0, Math.PI * 2); g.fill(); }
      }
      // Sen trên mặt vịnh vành (tránh cầu/sàn).
      for (i = 0; i < 60; i++) {
        var lx = coreW + rnd() * (W - coreW), ly = 760 + rnd() * (H - 820);
        if (rnd() < 0.45) { lx = rnd() * coreW; ly = coreH + rnd() * (H - coreH); }
        var onPier = (ex.piers || []).some(function (pr) {
          return lx > pr.rect.x - 30 && lx < pr.rect.x + pr.rect.w + 30 && ly > pr.rect.y - 30 && ly < pr.rect.y + pr.rect.h + 30;
        });
        if (onPier) continue;
        g.fillStyle = i % 3 ? 'rgba(62,140,84,0.8)' : 'rgba(84,165,96,0.8)';
        g.beginPath(); g.ellipse(lx, ly, 18 + rnd() * 16, 7 + rnd() * 6, rnd(), 0, Math.PI * 2); g.fill();
        if (i % 4 === 0) {
          g.fillStyle = '#f6b8cd';
          g.beginPath(); g.ellipse(lx, ly - 6, 7, 4, 0, 0, Math.PI * 2); g.fill();
          g.fillStyle = '#f7d154'; g.beginPath(); g.arc(lx, ly - 6, 3, 0, Math.PI * 2); g.fill();
        }
      }
    }

    // Tranh lõi nguyên khổ góc tây-bắc (Sơn Cốc: vành thủ tục cũ + tranh giữa).
    if (ex.theme === 'soncoc') {
      drawSonCocOuter(0, g);
      g.drawImage(img, 384, 256, 1152, 768);
    } else {
      g.drawImage(img, 0, 0, coreW, coreH);
    }

    // Làm mờ seam đông/nam: dán mảng texture lông vũ vắt qua mép lõi
    // (nửa trong lõi, nửa ngoài vành) để không thấy đường cắt thẳng.
    if (ex.theme !== 'tayluong') {
      for (i = 0; i < 150; i++) {
        var seamSrc = ex.waterRim && rnd() < 0.4 ? (ex.srcLand || ex.src) : ex.src;
        if (rnd() < 0.5) drawPatch(coreW + (rnd() - 0.5) * 90, rnd() * coreH, 140 + rnd() * 150, seamSrc, 0.26 + rnd() * 0.2);
        else drawPatch(rnd() * W, coreH + (rnd() - 0.5) * 90, 140 + rnd() * 150, ex.src, 0.26 + rnd() * 0.2);
      }
    }

    // Tây Lương: tường thành dọc seam đông/nam, mở cổng đông y450-570 và
    // cổng nam x730-870 (va chạm tương ứng ở mapdata extraObstacles).
    if (ex.theme === 'tayluong') {
      function cityWall(x, y, w, h) {
        g.fillStyle = '#8a7a5c'; g.fillRect(x, y, w, h);
        g.fillStyle = '#6d5f47';
        var horiz = w > h;
        for (var t = 0; t < (horiz ? w : h); t += 34) {
          if (horiz) g.fillRect(x + t, y - 6, 20, h + 12);
          else g.fillRect(x - 6, y + t, w + 12, 20);
        }
        g.fillStyle = '#4e4232';
        if (horiz) g.fillRect(x, y + h / 2 - 3, w, 6); else g.fillRect(x + w / 2 - 3, y, 6, h);
      }
      cityWall(coreW - 18, 0, 36, 450); cityWall(coreW - 18, 570, 36, coreH - 570);
      cityWall(0, coreH - 18, 730, 36); cityWall(870, coreH - 18, coreW - 870, 36);
      // Cổng thành: cột + mái ngói hai lối mở.
      [[coreW, 510], [800, coreH]].forEach(function (gp) {
        g.fillStyle = '#7a3b2e';
        g.fillRect(gp[0] - 66, gp[1] - 66, 16, 132); g.fillRect(gp[0] + 50, gp[1] - 66, 16, 132);
        g.fillStyle = '#54453a';
        g.beginPath(); g.moveTo(gp[0] - 92, gp[1] - 66); g.lineTo(gp[0], gp[1] - 104); g.lineTo(gp[0] + 92, gp[1] - 66); g.closePath(); g.fill();
        g.fillStyle = '#e4572e';
        g.beginPath(); g.ellipse(gp[0] - 58, gp[1] - 40, 9, 12, 0, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.ellipse(gp[0] + 58, gp[1] - 40, 9, 12, 0, 0, Math.PI * 2); g.fill();
      });
    }

    // Tông Môn: bóng vách đá dọc seam đông (vách lõi không phá).
    if (ex.theme === 'tongmon') {
      var cg = g.createLinearGradient(coreW - 30, 0, coreW + 130, 0);
      cg.addColorStop(0, 'rgba(40,48,40,0.5)'); cg.addColorStop(1, 'rgba(40,48,40,0)');
      g.fillStyle = cg; g.fillRect(coreW - 30, 0, 160, coreH);
      for (i = 0; i < 90; i++) {
        var rx = coreW + rnd() * 110, ry = rnd() * coreH;
        g.fillStyle = 'rgba(105,112,100,' + (0.35 + rnd() * 0.4).toFixed(2) + ')';
        g.beginPath(); g.ellipse(rx, ry, 12 + rnd() * 26, 7 + rnd() * 13, rnd(), 0, Math.PI * 2); g.fill();
      }
    }

    // Feature mặt đất theo chủ đề.
    (ex.features || []).forEach(function (f) {
      if (f.kind === 'field' && f.rect) {
        var fr = f.rect;
        g.fillStyle = ex.theme === 'ruong' ? '#5c9450' : '#749c52';
        g.fillRect(fr.x, fr.y, fr.w, fr.h);
        for (var fy = fr.y + 16; fy < fr.y + fr.h - 8; fy += 26) {
          g.strokeStyle = 'rgba(46,96,40,0.55)'; g.lineWidth = 5;
          g.beginPath(); g.moveTo(fr.x + 10, fy); g.lineTo(fr.x + fr.w - 10, fy); g.stroke();
          g.strokeStyle = 'rgba(190,225,140,0.5)'; g.lineWidth = 2;
          g.beginPath(); g.moveTo(fr.x + 10, fy - 5); g.lineTo(fr.x + fr.w - 10, fy - 5); g.stroke();
        }
        for (var fp2 = 0; fp2 < 26; fp2++) {
          drawPatch(fr.x + rnd() * fr.w, fr.y + rnd() * fr.h, 120 + rnd() * 130, ex.src, 0.28 + rnd() * 0.18);
        }
        g.strokeStyle = 'rgba(90,110,60,0.9)'; g.lineWidth = 6; g.strokeRect(fr.x, fr.y, fr.w, fr.h);
        g.strokeStyle = 'rgba(90,160,190,0.8)'; g.lineWidth = 4;
        g.beginPath(); g.moveTo(fr.x, fr.y + fr.h); g.lineTo(fr.x + fr.w, fr.y + fr.h); g.stroke();
      } else if (f.kind === 'bridge' && f.rect) {
        var br = f.rect;
        g.fillStyle = 'rgba(30,16,12,0.55)'; g.fillRect(br.x + 5, br.y + 9, br.w, br.h);
        g.fillStyle = '#8d8578'; g.fillRect(br.x, br.y, br.w, br.h);
        g.strokeStyle = 'rgba(70,64,54,0.7)'; g.lineWidth = 2;
        var horizB = br.w > br.h;
        for (var bt = 14; bt < (horizB ? br.w : br.h); bt += 26) {
          g.beginPath();
          if (horizB) { g.moveTo(br.x + bt, br.y + 3); g.lineTo(br.x + bt, br.y + br.h - 3); }
          else { g.moveTo(br.x + 3, br.y + bt); g.lineTo(br.x + br.w - 3, br.y + bt); }
          g.stroke();
        }
        g.strokeStyle = '#5d5548'; g.lineWidth = 6; g.strokeRect(br.x + 3, br.y + 3, br.w - 6, br.h - 6);
      } else if (f.rx) {
        // Bờ/rim feature
        g.fillStyle = f.kind === 'lava' ? 'rgba(60,30,20,0.85)'
          : f.kind === 'swordscar' ? 'rgba(70,74,76,0.5)'
          : f.kind === 'plaza' ? 'rgba(150,140,118,0.9)'
          : 'rgba(196,178,132,0.55)';
        g.beginPath(); g.ellipse(f.x, f.y, f.rx + 9, f.ry + 7, 0, 0, Math.PI * 2); g.fill();
        var fg2 = g.createRadialGradient(f.x - f.rx * 0.3, f.y - f.ry * 0.4, 10, f.x, f.y, f.rx);
        if (f.kind === 'lava') { fg2.addColorStop(0, '#e88a2e'); fg2.addColorStop(0.45, '#c24a12'); fg2.addColorStop(1, '#5e1c06'); }
        else if (f.kind === 'icepond') { fg2.addColorStop(0, '#eef7fa'); fg2.addColorStop(0.6, '#bcd9e6'); fg2.addColorStop(1, '#8fb8cc'); }
        else if (f.kind === 'swordscar') { fg2.addColorStop(0, '#c9ccca'); fg2.addColorStop(1, '#8b9092'); }
        else if (f.kind === 'plaza') { fg2.addColorStop(0, '#c4b99e'); fg2.addColorStop(1, '#a29476'); }
        else { fg2.addColorStop(0, '#7fb6c4'); fg2.addColorStop(0.55, '#4d8a9c'); fg2.addColorStop(1, '#35687c'); }
        g.fillStyle = fg2;
        g.beginPath(); g.ellipse(f.x, f.y, f.rx, f.ry, 0, 0, Math.PI * 2); g.fill();
        // Vết nứt băng / vết kiếm / vệt sáng nước / than dung nham.
        g.save();
        g.beginPath(); g.ellipse(f.x, f.y, f.rx, f.ry, 0, 0, Math.PI * 2); g.clip();
        for (var ci = 0; ci < 26; ci++) {
          var ca = rnd() * Math.PI * 2, cr = rnd() * 0.85;
          var cxx = f.x + Math.cos(ca) * f.rx * cr, cyy = f.y + Math.sin(ca) * f.ry * cr;
          if (f.kind === 'icepond' || f.kind === 'swordscar') {
            g.strokeStyle = f.kind === 'icepond' ? 'rgba(255,255,255,0.75)' : 'rgba(60,64,66,0.65)';
            g.lineWidth = 1.6;
            g.beginPath(); g.moveTo(cxx, cyy);
            g.lineTo(cxx + (rnd() - 0.5) * 130, cyy + (rnd() - 0.5) * 50); g.stroke();
          } else if (f.kind === 'lava') {
            g.fillStyle = ci % 3 ? 'rgba(255,190,80,0.8)' : 'rgba(40,18,12,0.75)';
            g.beginPath(); g.ellipse(cxx, cyy, 8 + rnd() * 26, 4 + rnd() * 10, rnd(), 0, Math.PI * 2); g.fill();
          } else if (f.kind === 'plaza') {
            g.strokeStyle = 'rgba(110,100,80,0.35)'; g.lineWidth = 1.6;
            g.beginPath(); g.moveTo(f.x - f.rx + ci * 28, f.y - f.ry); g.lineTo(f.x - f.rx + ci * 28, f.y + f.ry); g.stroke();
            g.beginPath(); g.moveTo(f.x - f.rx, f.y - f.ry + ci * 18); g.lineTo(f.x + f.rx, f.y - f.ry + ci * 18); g.stroke();
          } else {
            g.strokeStyle = 'rgba(255,255,255,0.4)'; g.lineWidth = 1.6;
            g.beginPath(); g.moveTo(cxx, cyy);
            g.quadraticCurveTo(cxx + 16, cyy - 4, cxx + 34, cyy); g.stroke();
          }
        }
        g.restore();
      }
    });

    // Cầu/sàn gỗ Vịnh (vẽ sau mặt nước, trước chi tiết).
    if (ex.waterRim) {
      (ex.piers || []).forEach(function (pr) {
        var r = pr.rect;
        g.fillStyle = 'rgba(20,50,60,0.35)'; g.fillRect(r.x + 6, r.y + 10, r.w, r.h);
        g.fillStyle = '#8a6a42'; g.fillRect(r.x, r.y, r.w, r.h);
        for (var pw = 0; pw < 40; pw++) {
          g.fillStyle = pw % 2 ? 'rgba(120,90,52,0.35)' : 'rgba(160,124,76,0.3)';
          if (r.w > r.h) g.fillRect(r.x + rnd() * r.w, r.y + 3, 30 + rnd() * 60, r.h - 6);
          else g.fillRect(r.x + 3, r.y + rnd() * r.h, r.w - 6, 30 + rnd() * 60);
        }
        g.strokeStyle = 'rgba(70,48,26,0.8)'; g.lineWidth = 2.4;
        if (r.w > r.h) {
          for (var px = r.x + 14; px < r.x + r.w; px += 26) {
            g.beginPath(); g.moveTo(px, r.y + 3); g.lineTo(px, r.y + r.h - 3); g.stroke();
          }
        } else {
          for (var py = r.y + 14; py < r.y + r.h; py += 26) {
            g.beginPath(); g.moveTo(r.x + 3, py); g.lineTo(r.x + r.w - 3, py); g.stroke();
          }
        }
        g.strokeStyle = '#6d5230'; g.lineWidth = 5; g.strokeRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
        // Cọc cầu + đèn lồng hai mép.
        var along = Math.max(r.w, r.h);
        for (var pp = 40; pp < along; pp += 150) {
          var spots = r.w > r.h
            ? [[r.x + pp, r.y + 9], [r.x + pp, r.y + r.h - 9]]
            : [[r.x + 9, r.y + pp], [r.x + r.w - 9, r.y + pp]];
          spots.forEach(function (sp) {
            g.fillStyle = '#5d4426'; g.fillRect(sp[0] - 3, sp[1] - 24, 6, 28);
            g.fillStyle = 'rgba(255,190,90,0.5)';
            g.beginPath(); g.arc(sp[0], sp[1] - 30, 9, 0, Math.PI * 2); g.fill();
            g.fillStyle = '#e4572e';
            g.beginPath(); g.ellipse(sp[0], sp[1] - 30, 7, 9, 0, 0, Math.PI * 2); g.fill();
          });
        }
      });
      // Thuyền nan neo ven sàn đông/nam.
      [[2320, 1010, 0.35], [700, 1620, -0.4], [2050, 1660, 0.15]].forEach(function (bt) {
        g.save(); g.translate(bt[0], bt[1]); g.rotate(bt[2]);
        g.fillStyle = 'rgba(20,50,60,0.3)';
        g.beginPath(); g.ellipse(4, 14, 74, 16, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#7a5a34';
        g.beginPath(); g.moveTo(-78, 0); g.quadraticCurveTo(0, 30, 78, 0);
        g.quadraticCurveTo(40, -12, 0, -12); g.quadraticCurveTo(-40, -12, -78, 0); g.closePath(); g.fill();
        g.fillStyle = '#97744a';
        g.beginPath(); g.ellipse(0, -4, 58, 11, 0, 0, Math.PI * 2); g.fill();
        g.restore();
      });
    }

    // Đường mòn nối lõi -> vành (Vịnh dùng cầu gỗ, không vẽ đường đất).
    if (!ex.waterRim) {
      g.lineCap = 'round'; g.lineJoin = 'round';
      function strokePaths(width, style, alpha) {
        g.strokeStyle = style; g.lineWidth = width; g.globalAlpha = alpha;
        ex.paths.forEach(function (line) {
          g.beginPath();
          line.forEach(function (pt, idx) { if (idx === 0) g.moveTo(pt[0], pt[1]); else g.lineTo(pt[0], pt[1]); });
          g.stroke();
        });
        g.globalAlpha = 1;
      }
      strokePaths(42, 'rgba(60,48,32,0.32)', 1);
      strokePaths(33, pal.path, 0.85);
      strokePaths(19, pal.pathLight, 0.7);
      // Đá lát / vệt bánh dọc đường.
      ex.paths.forEach(function (line) {
        for (var sIdx = 0; sIdx + 1 < line.length; sIdx++) {
          var a = line[sIdx], b = line[sIdx + 1];
          var len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          for (var d = 24; d < len; d += 52) {
            var t = d / len;
            var px2 = a[0] + (b[0] - a[0]) * t + (rnd() - 0.5) * 18;
            var py2 = a[1] + (b[1] - a[1]) * t + (rnd() - 0.5) * 12;
            g.fillStyle = 'rgba(90,78,58,0.3)';
            g.beginPath(); g.ellipse(px2, py2, 7 + rnd() * 7, 4 + rnd() * 4, rnd(), 0, Math.PI * 2); g.fill();
          }
        }
      });
    }

    // Chi tiết mặt đất tất định theo chủ đề (không phẳng/thưa).
    for (i = 0; i < 1700; i++) {
      p = rimPoint();
      var dx2 = p[0], dy2 = p[1];
      if (ex.waterRim && dx2 > coreW && dy2 < 672 + 55 * Math.sin((dx2 - 1920) / 420)) {
        // cỏ/hoa bờ đông
        g.strokeStyle = 'rgba(40,90,44,0.55)'; g.lineWidth = 1.4;
        g.beginPath(); g.moveTo(dx2, dy2); g.quadraticCurveTo(dx2 + 3, dy2 - 7, dx2 + (rnd() - 0.5) * 8, dy2 - 13); g.stroke();
        continue;
      }
      if (pal.detail === 'grass') {
        if (i % 19 === 0) {
          g.fillStyle = i % 38 ? '#f6c9d8' : '#fff0a8';
          g.beginPath(); g.arc(dx2, dy2, 2.6, 0, Math.PI * 2); g.fill();
        } else if (i % 23 === 0) {
          g.fillStyle = 'rgba(120,125,112,0.75)';
          g.beginPath(); g.ellipse(dx2, dy2, 7, 4, rnd(), 0, Math.PI * 2); g.fill();
        } else {
          g.strokeStyle = 'rgba(38,86,42,0.55)'; g.lineWidth = 1.4;
          g.beginPath(); g.moveTo(dx2, dy2);
          g.quadraticCurveTo(dx2 + 3, dy2 - 7, dx2 + (rnd() - 0.5) * 9, dy2 - 13); g.stroke();
        }
      } else if (pal.detail === 'snow') {
        g.fillStyle = i % 7 ? 'rgba(255,255,255,0.75)' : 'rgba(160,200,220,0.8)';
        g.beginPath(); g.arc(dx2, dy2, 1.6 + rnd() * 2.2, 0, Math.PI * 2); g.fill();
        if (i % 29 === 0) {
          g.strokeStyle = 'rgba(120,170,200,0.6)'; g.lineWidth = 1.5;
          g.beginPath(); g.moveTo(dx2, dy2); g.lineTo(dx2 + (rnd() - 0.5) * 90, dy2 + (rnd() - 0.5) * 36); g.stroke();
        }
      } else if (pal.detail === 'sand') {
        g.strokeStyle = 'rgba(170,135,80,0.55)'; g.lineWidth = 2;
        g.beginPath(); g.moveTo(dx2 - 22, dy2);
        g.quadraticCurveTo(dx2, dy2 - 7, dx2 + 22, dy2); g.stroke();
        if (i % 31 === 0) {
          g.fillStyle = 'rgba(130,105,70,0.8)';
          g.beginPath(); g.ellipse(dx2, dy2, 8, 5, rnd(), 0, Math.PI * 2); g.fill();
        }
      } else if (pal.detail === 'ember') {
        g.fillStyle = i % 9 ? 'rgba(30,20,16,0.7)' : 'rgba(255,140,50,0.85)';
        g.beginPath(); g.arc(dx2, dy2, 1.8 + rnd() * 2.6, 0, Math.PI * 2); g.fill();
        if (i % 27 === 0) {
          g.strokeStyle = 'rgba(255,110,30,0.55)'; g.lineWidth = 2;
          g.beginPath(); g.moveTo(dx2, dy2); g.lineTo(dx2 + (rnd() - 0.5) * 80, dy2 + (rnd() - 0.5) * 40); g.stroke();
        }
      } else if (pal.detail === 'ash') {
        g.fillStyle = i % 6 ? 'rgba(70,74,76,0.6)' : 'rgba(210,214,212,0.7)';
        g.beginPath(); g.arc(dx2, dy2, 1.6 + rnd() * 2.4, 0, Math.PI * 2); g.fill();
        if (i % 25 === 0) {
          g.strokeStyle = 'rgba(60,64,66,0.55)'; g.lineWidth = 1.6;
          g.beginPath(); g.moveTo(dx2 - 26, dy2); g.lineTo(dx2 + 26, dy2 + (rnd() - 0.5) * 16); g.stroke();
        }
      } else if (pal.detail === 'water') {
        g.strokeStyle = 'rgba(255,255,255,' + (0.14 + rnd() * 0.2).toFixed(2) + ')';
        g.lineWidth = 1.6;
        g.beginPath(); g.moveTo(dx2, dy2);
        g.quadraticCurveTo(dx2 + 16, dy2 - 4, dx2 + 34, dy2); g.stroke();
      }
    }

    // Viền biên ngoài: tối dần + bụi/đá khép vành (chừa cổng biên).
    var exitPts = (map.exits || []).map(function (e) { return [e.rect.x + e.rect.w / 2, e.rect.y + e.rect.h / 2]; });
    function nearExit(x, y) {
      return exitPts.some(function (ep) { return Math.hypot(x - ep[0], y - ep[1]) < 110; });
    }
    var edgeGrads = [
      [W - 90, 0, 90, H, g.createLinearGradient(W - 90, 0, W, 0)],
      [0, H - 90, W, 90, g.createLinearGradient(0, H - 90, 0, H)]
    ];
    edgeGrads.forEach(function (eg) {
      eg[4].addColorStop(0, 'rgba(10,16,12,0)'); eg[4].addColorStop(1, 'rgba(10,16,12,0.42)');
      g.fillStyle = eg[4]; g.fillRect(eg[0], eg[1], eg[2], eg[3]);
    });
    for (i = 0; i < 240; i++) {
      var exx, eyy;
      if (rnd() < 0.5) { exx = W - 14 - rnd() * 46; eyy = rnd() * H; }
      else { exx = rnd() * W; eyy = H - 14 - rnd() * 46; }
      if (nearExit(exx, eyy)) continue;
      g.fillStyle = pal.detail === 'snow' ? 'rgba(230,242,248,0.85)'
        : pal.detail === 'sand' ? 'rgba(190,155,95,0.85)'
        : pal.detail === 'ember' ? 'rgba(45,30,24,0.9)'
        : pal.detail === 'water' ? 'rgba(70,130,90,0.7)'
        : 'rgba(52,92,48,0.8)';
      g.beginPath(); g.ellipse(exx, eyy, 14 + rnd() * 22, 8 + rnd() * 12, rnd(), 0, Math.PI * 2); g.fill();
    }

    return layer;
  }

  function drawExpandedBg(nowSec) {
    var ex = mapData.expand;
    var img = assets[mapData.bgImage];
    if (!ex || !img || !img.complete || !(img.naturalWidth > 0)) return false;
    var cache = expandBgCache[mapData.id];
    if (!cache || cache.img !== img) {
      cache = { img: img, canvas: buildExpandBg(mapData, img) };
      expandBgCache[mapData.id] = cache;
    }
    ctx.drawImage(cache.canvas, 0, 0);
    if (currentQuality === 'thap') return true;
    // Lớp động nhẹ trên vành: gợn hồ, than dung nham, lấp lánh băng/nước.
    ctx.save();
    (ex.features || []).forEach(function (f, fi) {
      if (!f.rx) return;
      for (var ri = 0; ri < 5; ri++) {
        var rp = (nowSec * 0.14 + ri / 5 + fi * 0.37) % 1;
        if (f.kind === 'lava') {
          ctx.fillStyle = 'rgba(255,200,90,' + ((1 - rp) * 0.5).toFixed(3) + ')';
          ctx.beginPath();
          ctx.arc(f.x + Math.sin(fi * 7 + ri * 2.4) * f.rx * 0.5, f.y + Math.cos(fi * 5 + ri * 1.9) * f.ry * 0.5 - rp * 26, 2 + rp * 4, 0, Math.PI * 2);
          ctx.fill();
        } else if (f.kind === 'pond' || f.kind === 'oasis' || f.kind === 'icepond') {
          ctx.strokeStyle = 'rgba(240,255,255,' + ((1 - rp) * 0.4).toFixed(3) + ')';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.ellipse(f.x, f.y, 14 + rp * f.rx * 0.8, 6 + rp * f.ry * 0.8, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    });
    if (ex.waterRim) {
      for (var ci = 0; ci < 70; ci++) {
        var cx = ex.coreW + ((ci * 211 + nowSec * (10 + ci % 5 * 4)) % (mapData.width - ex.coreW + 60)) - 30;
        var cy = 720 + (ci * 137 % (mapData.height - 780));
        if (ci % 2) { cx = (ci * 197 + nowSec * 14) % mapData.width; cy = ex.coreH + (ci * 149 % (mapData.height - ex.coreH)); }
        var onPier = (ex.piers || []).some(function (pr) {
          return cx > pr.rect.x && cx < pr.rect.x + pr.rect.w && cy > pr.rect.y && cy < pr.rect.y + pr.rect.h;
        });
        if (onPier) continue;
        ctx.strokeStyle = 'rgba(255,255,255,' + (0.13 + (ci % 4) * 0.06).toFixed(2) + ')';
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(cx, cy);
        ctx.quadraticCurveTo(cx + 16, cy - 4, cx + 34, cy); ctx.stroke();
      }
    }
    ctx.restore();
    return true;
  }

  function render() {
    if (!ctx || !canvas) return;

    // Đợt KIẾP VÂN vòng 2/3: độ nhấc vẽ của nhân vật trong pha kết độ
    // kiếp — tính MỘT lần cho cả khung (thân, nón, kiếm, hào quang dùng
    // chung một giá trị nên không lệch nhau); ngoài cảnh độ kiếp là 0.
    playerLiftY = computeTribulationLift();

    // Đợt RETINA: DPR có thể đổi (zoom trình duyệt) mà không qua resize —
    // đồng bộ lại backing store khi thấy khác; render() đặt lại transform
    // ngay sau đó nên khung hiện tại vẫn vẽ đúng.
    if (typeof window !== 'undefined' && getCappedDpr() !== renderScale) resizeCanvas();

    // Đợt RETINA: đặt transform DPR trước save() để toàn bộ mã vẽ hiện có
    // (tọa độ CSS) không đổi mà vẫn ra đủ điểm ảnh thật; restore() cuối
    // render() quay về đúng transform này cho phần vẽ không gian màn hình.
    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
    ctx.save();
    ctx.fillStyle = '#141a16';
    ctx.fillRect(0, 0, canvasCssW, canvasCssH);

    ctx.scale(camera.scale, camera.scale);
    var renderCamX = camera.x;
    var renderCamY = camera.y;
    if (screenShakeTimer > 0) {
      renderCamX += (Math.random() - 0.5) * screenShakeIntensity;
      renderCamY += (Math.random() - 0.5) * screenShakeIntensity;
    }
    ctx.translate(-renderCamX, -renderCamY);

    // 1. Vẽ ảnh nền bản đồ hiện tại (Brief §2: 1920x1280)
    // Ruộng Linh Mễ vẽ nền thủ tục — phải rẽ trước nhánh ảnh chung vì
    // bgImage null rơi về assets.map_bg (nền Miếu Hoang, luôn nạp sẵn).
    // Đợt DANMAP: Phòng Luyện Đan vẽ nền thủ tục nội thất gian phòng nếu chưa có ảnh PNG
    var bgImg = assets[mapData.bgImage] || (mapData.id === 'rung-doc' ? assets.map_rung_doc_bg : assets.map_bg);
    // Đợt M2: Tây Lương chưa có tranh nền — vẽ nền thủ tục theo map id,
    // không dùng nền của map khác (tránh nền sai + cổng minimap).
    if (currentMapId === 'bi-canh-vo-han') {
      // Đợt BI-CANH-VO-HAN: nền thủ tục theo layout tầng hiện tại
      // (GameVoHan tự vẽ canvas 2560x1920 mỗi tầng — tile PNG + tường +
      // đuốc + rương; vật trang trí vẽ bằng standee; engine chỉ drawImage).
      if (typeof window !== 'undefined' && window.GameVoHan && window.GameVoHan.drawBackground) {
        window.GameVoHan.drawBackground(ctx);
      } else {
        ctx.fillStyle = '#20242a';
        ctx.fillRect(0, 0, mapData.width, mapData.height);
      }
    } else if (mapData.expand && drawExpandedBg(performance.now() / 1000)) {
      // MAPEXPAND: tranh lõi nguyên khổ + vành đông/nam (canvas đệm).
    } else if (currentMapId === 'tay-luong') {
      // TAYLUONG-CITADEL 2026-12-26: tranh nền tòa thành; chưa nạp xong thì nền thủ tục cũ.
      var tlImg = assets[mapData.bgImage];
      if (tlImg && tlImg.complete && tlImg.naturalWidth > 0) {
        ctx.drawImage(tlImg, 0, 0, mapData.width, mapData.height);
      } else {
        renderTayLuongBg();
      }
    } else if (mapData.id === 'ruong-linh-me' || currentMapId === 'ruong-linh-me') {
      var lmImg = assets[mapData.bgImage];
      if (lmImg && lmImg.complete && lmImg.naturalWidth > 0) {
        ctx.drawImage(lmImg, 0, 0, mapData.width, mapData.height);
      } else {
        drawRuongLinhMeProceduralBg(ctx, mapData.width, mapData.height, nowSecH);
      }
    } else if (mapData.id === 'phong-luyen-dan' || currentMapId === 'phong-luyen-dan') {
      var pldImg = assets[mapData.bgImage];
      if (pldImg && pldImg.complete && pldImg.naturalWidth > 0) {
        ctx.drawImage(pldImg, 0, 0, mapData.width, mapData.height);
      } else {
        drawPhongLuyenDanProceduralBg(ctx, mapData.width, mapData.height);
      }
    } else if (currentMapId === 'vinh-ngu-dinh') {
      drawVinhNguDinhBg(performance.now() / 1000, assets[mapData.bgImage]);
    } else if (currentMapId === 'son-coc') {
      // SONCOCEXPAND 2026-12-26: vành ngoài vẽ thủ tục, tranh nền gốc
      // 1152x768 đặt vào giữa (384,256) của map 1920x1280.
      drawSonCocOuter(performance.now() / 1000);
      if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
        ctx.drawImage(bgImg, 384, 256, 1152, 768);
      }
    } else if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
      ctx.drawImage(bgImg, 0, 0, mapData.width, mapData.height);
    }
    // WATERREAL 2026-12-26: thác/hồ/suối chảy trên nền, dưới thực thể.
    drawFlowingWater(performance.now() / 1000);
    // MAPLIVE: sương/mây trôi trên nền, dưới thực thể
    drawMapAmbience(performance.now() / 1000, false);

    // 2. Gợn sóng nhấp chuột
    if (clickRipple) {
      ctx.save();
      ctx.strokeStyle = 'rgba(233, 217, 168, ' + Math.max(0, clickRipple.alpha) + ')';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(clickRipple.x, clickRipple.y, clickRipple.radius * 1.3, clickRipple.radius * 0.7, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Vẽ hiệu ứng cảnh báo kỹ năng dưới đất (Telegraphs)
    for (var v = 0; v < visualEffects.length; v++) {
      var vfx = visualEffects[v];
      if (vfx.type === 'telegraph_re_troi' && getSettingsCached().showBossTelegraph !== false) {
        ctx.save();
        var progress = 1.0 - (vfx.timer / vfx.duration);
        ctx.strokeStyle = vfx.color ? vfx.color : 'rgba(180, 70, 220, 0.85)';
        ctx.lineWidth = 2.5;
        if (vfx.color) {
          ctx.save();
          ctx.globalAlpha = 0.15 + progress * 0.25;
          ctx.fillStyle = vfx.color;
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(140, 40, 180, ' + (0.15 + progress * 0.25) + ')';
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        // Vòng co lại báo thời điểm nổ
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(vfx.x, vfx.y, vfx.radius * (1.0 - progress), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Đợt V1 chặng 0: vẽ telegraph vùng (cùng lớp đất, cùng mẫu co dần báo
      // thời điểm kích hoạt như telegraph_re_troi; đa giác vẽ theo hình thật).
      if (vfx.type === 'telegraph_zone' && getSettingsCached().showBossTelegraph !== false) {
        ctx.save();
        var zProgress = 1.0 - (vfx.timer / vfx.duration);
        ctx.strokeStyle = vfx.color ? vfx.color : 'rgba(255, 120, 60, 0.85)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        if (vfx.shape && vfx.shape.kind === 'polygon' && Array.isArray(vfx.shape.points) && vfx.shape.points.length >= 3) {
          ctx.moveTo(vfx.shape.points[0][0], vfx.shape.points[0][1]);
          for (var zp = 1; zp < vfx.shape.points.length; zp++) {
            ctx.lineTo(vfx.shape.points[zp][0], vfx.shape.points[zp][1]);
          }
          ctx.closePath();
        } else {
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
        }
        ctx.globalAlpha = 0.15 + zProgress * 0.25;
        ctx.fillStyle = vfx.color ? vfx.color : 'rgba(255, 120, 60, 1)';
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.stroke();
        // Vòng co lại báo thời điểm kích hoạt (chỉ cho telegraph tròn)
        if (!vfx.shape || vfx.shape.kind !== 'polygon') {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius * (1.0 - zProgress), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Đợt V1 chặng 1: vẽ trũng sương độc — mảng xanh lục mờ đập nhịp + viền
      // + bọt khí độc trôi trong trũng (cùng lớp đất như telegraph; chỉ là
      // chỉ thị hình ảnh, không sinh ảnh raster mới).
      if (vfx.type === 'poison_fog') {
        ctx.save();
        var fogNow = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0;
        var fogPulse = 0.5 + 0.5 * Math.sin(fogNow * 1.6 + (vfx.seed || 0));
        ctx.globalAlpha = 0.16 + fogPulse * 0.10;
        ctx.fillStyle = '#7ddc4a';
        ctx.beginPath();
        ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.55;
        ctx.strokeStyle = '#a8f07e';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
        ctx.stroke();
        // Bọt khí độc trôi trong trũng (3 bọt, xoay chậm theo thời gian)
        ctx.fillStyle = 'rgba(220, 255, 170, 0.7)';
        for (var fb = 0; fb < 3; fb++) {
          var fa = fogNow * 0.5 + (vfx.seed || 0) + fb * (Math.PI * 2 / 3);
          var fr = vfx.radius * (0.35 + 0.15 * (fb % 2));
          ctx.beginPath();
          ctx.arc(vfx.x + Math.cos(fa) * fr, vfx.y + Math.sin(fa) * fr * 0.6, 5 + fogPulse * 3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      // Đợt V1 chặng 2: vẽ mặt băng trượt — mảng xanh băng nhạt đập nhịp +
      // viền sáng, cùng lớp đất như trũng sương (chỉ là chỉ thị hình ảnh).
      if (vfx.type === 'ice_sheet') {
        ctx.save();
        var iceNow = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0;
        var icePulse = 0.5 + 0.5 * Math.sin(iceNow * 1.2 + (vfx.seed || 0));
        ctx.globalAlpha = 0.10 + icePulse * 0.06;
        ctx.fillStyle = '#aee1ff';
        ctx.fillRect(vfx.x - vfx.w / 2, vfx.y - vfx.h / 2, vfx.w, vfx.h);
        ctx.globalAlpha = 0.45;
        ctx.strokeStyle = '#d8f1ff';
        ctx.lineWidth = 2;
        ctx.strokeRect(vfx.x - vfx.w / 2, vfx.y - vfx.h / 2, vfx.w, vfx.h);
        // Vệt sáng chéo chạy chậm trên mặt băng (đọc ra mặt băng trơn)
        ctx.globalAlpha = 0.10 + icePulse * 0.08;
        ctx.fillStyle = '#ffffff';
        var sheenX = vfx.x - vfx.w / 2 + ((iceNow * 60) % (vfx.w + 240)) - 120;
        ctx.beginPath();
        ctx.moveTo(sheenX, vfx.y - vfx.h / 2);
        ctx.lineTo(sheenX + 120, vfx.y - vfx.h / 2);
        ctx.lineTo(sheenX + 40, vfx.y + vfx.h / 2);
        ctx.lineTo(sheenX - 80, vfx.y + vfx.h / 2);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Đợt V1 chặng 2: vẽ ô băng nứt theo cấp — cấp 0 chỉ viền mờ, cấp 1
      // hai vết nứt, cấp 2 nhiều vết nứt + viền cảnh báo đập nhịp, cấp 3
      // lỗ nước tối (đã vỡ, chờ tái tạo).
      if (vfx.type === 'ice_crack') {
        ctx.save();
        var iceCrackStage = (typeof vfx.stage === 'number') ? vfx.stage : 0;
        var iceCrackNow = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0;
        if (iceCrackStage >= 3) {
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = '#0d3a5c';
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = '#7fc4ee';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.globalAlpha = 0.35 + (iceCrackStage === 2 ? 0.25 * (0.5 + 0.5 * Math.sin(iceCrackNow * 6)) : 0);
          ctx.strokeStyle = iceCrackStage === 2 ? '#ffffff' : '#cfeeff';
          ctx.lineWidth = iceCrackStage === 2 ? 2.5 : 1.5;
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.stroke();
          // Vết nứt: góc cố định theo seed của ô (đọc ổn định giữa các khung)
          var crackCount = iceCrackStage === 1 ? 2 : (iceCrackStage === 2 ? 5 : 0);
          ctx.strokeStyle = '#e8f6ff';
          ctx.lineWidth = 1.5;
          for (var ck = 0; ck < crackCount; ck++) {
            var ca = (vfx.seed || 0) + ck * 2.1;
            var cr = vfx.radius * (0.45 + 0.35 * ((ck % 2) + 1) / 2);
            var cx2 = vfx.x + Math.cos(ca) * cr;
            var cy2 = vfx.y + Math.sin(ca) * cr * 0.8;
            ctx.beginPath();
            ctx.moveTo(vfx.x, vfx.y);
            ctx.lineTo((vfx.x + cx2) / 2 + Math.sin(ca) * 8, (vfx.y + cy2) / 2 - Math.cos(ca) * 8);
            ctx.lineTo(cx2, cy2);
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Đợt V1 chặng 3: vẽ họng phun dung nham theo pha nhịp — calm: miệng
      // họng tối + viền cam mờ đập nhịp chậm; warn: mảng cam sáng đập nhanh
      // + vệt sáng bốc lên (báo sắp phun); erupt: cột dung nham sáng (vàng
      // cam + lõi trắng) + tia lửa bắn lên. Cùng lớp đất như trũng sương.
      if (vfx.type === 'lava_vent') {
        ctx.save();
        var lavaNow = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0;
        var lavaPhase = vfx.phase || 'calm';
        if (lavaPhase === 'erupt') {
          var eruptPulse = 0.5 + 0.5 * Math.sin(lavaNow * 9 + (vfx.seed || 0));
          ctx.globalAlpha = 0.55 + eruptPulse * 0.25;
          ctx.fillStyle = '#ff7a1a';
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = '#ffd23e';
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius * (0.45 + eruptPulse * 0.15), 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = '#fff6d8';
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius * 0.2, 0, Math.PI * 2);
          ctx.fill();
          // Tia lửa bắn lên khỏi cột (3 tia, vị trí xoay theo thời gian)
          ctx.strokeStyle = '#ffb347';
          ctx.lineWidth = 2;
          for (var ls = 0; ls < 3; ls++) {
            var la = lavaNow * 2.2 + (vfx.seed || 0) + ls * (Math.PI * 2 / 3);
            var lr = vfx.radius * 0.7;
            ctx.beginPath();
            ctx.moveTo(vfx.x + Math.cos(la) * lr * 0.4, vfx.y + Math.sin(la) * lr * 0.4 - 6);
            ctx.lineTo(vfx.x + Math.cos(la) * lr, vfx.y + Math.sin(la) * lr - 26);
            ctx.stroke();
          }
        } else if (lavaPhase === 'warn') {
          var warnPulse = 0.5 + 0.5 * Math.sin(lavaNow * 6 + (vfx.seed || 0));
          ctx.globalAlpha = 0.30 + warnPulse * 0.25;
          ctx.fillStyle = '#ff6e1e';
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = '#ffc46b';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.stroke();
          // Vệt sáng bốc lên từ họng (báo sắp phun)
          ctx.globalAlpha = 0.35 + warnPulse * 0.3;
          ctx.strokeStyle = '#ffe9a8';
          ctx.lineWidth = 2;
          for (var lw = 0; lw < 2; lw++) {
            var lx = vfx.x + (lw === 0 ? -vfx.radius * 0.35 : vfx.radius * 0.35);
            ctx.beginPath();
            ctx.moveTo(lx, vfx.y - vfx.radius * 0.3);
            ctx.lineTo(lx, vfx.y - vfx.radius * (0.9 + warnPulse * 0.3));
            ctx.stroke();
          }
        } else {
          var calmPulse = 0.5 + 0.5 * Math.sin(lavaNow * 1.4 + (vfx.seed || 0));
          ctx.globalAlpha = 0.8;
          ctx.fillStyle = '#2a1210';
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.25 + calmPulse * 0.2;
          ctx.strokeStyle = '#ff7a2a';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(vfx.x, vfx.y, vfx.radius, 0, Math.PI * 2);
          ctx.stroke();
          // Than hồng âm ỉ trong họng (2 đốm, sáng tối theo nhịp chậm)
          ctx.globalAlpha = 0.3 + calmPulse * 0.4;
          ctx.fillStyle = '#ff5a1e';
          ctx.beginPath();
          ctx.arc(vfx.x - vfx.radius * 0.3, vfx.y + vfx.radius * 0.15, 5, 0, Math.PI * 2);
          ctx.arc(vfx.x + vfx.radius * 0.3, vfx.y - vfx.radius * 0.1, 4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Đợt V1 chặng 4: vẽ ô cát lún Hoang Mạc — mảng vàng nâu tối + xoáy
      // cát quay chậm + hạt cát bị hút vào tâm (cùng lớp đất như trũng sương;
      // chỉ là chỉ thị hình ảnh, không sinh ảnh raster mới).
      if (vfx.type === 'cat_lun') {
        ctx.save();
        var qsNow = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0;
        var qsPulse = 0.5 + 0.5 * Math.sin(qsNow * 1.1 + (vfx.seed || 0));
        ctx.globalAlpha = 0.20 + qsPulse * 0.08;
        ctx.fillStyle = '#a97c3f';
        ctx.beginPath();
        ctx.ellipse(vfx.x, vfx.y, vfx.radius, vfx.radius * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.45;
        ctx.strokeStyle = '#e2c184';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(vfx.x, vfx.y, vfx.radius, vfx.radius * 0.72, 0, 0, Math.PI * 2);
        ctx.stroke();
        // Xoáy cát: 3 vòng cung quay chậm quanh tâm ô
        ctx.globalAlpha = 0.35 + qsPulse * 0.2;
        ctx.strokeStyle = '#f3dcae';
        ctx.lineWidth = 1.6;
        for (var qa = 0; qa < 3; qa++) {
          var qsA0 = qsNow * 0.9 + (vfx.seed || 0) + qa * (Math.PI * 2 / 3);
          var qsR = vfx.radius * (0.35 + 0.2 * qa);
          ctx.beginPath();
          ctx.ellipse(vfx.x, vfx.y, qsR, qsR * 0.72, 0, qsA0, qsA0 + 1.6);
          ctx.stroke();
        }
        // Hạt cát bị hút vào tâm (2 hạt, bán kính co theo thời gian)
        ctx.fillStyle = 'rgba(250, 230, 180, 0.75)';
        for (var qp = 0; qp < 2; qp++) {
          var qpPhase = ((qsNow * 0.35 + qp * 0.5 + (vfx.seed || 0)) % 1);
          var qpr = vfx.radius * (1 - qpPhase) * 0.8;
          var qpa = qsNow * 1.4 + qp * Math.PI;
          ctx.beginPath();
          ctx.arc(vfx.x + Math.cos(qpa) * qpr, vfx.y + Math.sin(qpa) * qpr * 0.72, 3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Đợt V1 chặng 5: vẽ làn kiếm khí quét Kiếm Trủng — mảng màu bạc lạnh
      // theo pha (calm: vệt khí mờ nhạt; warn: vệt sáng bạc đập nhanh báo sắp quét;
      // sweep: luồng kiếm khí bạc lướt qua).
      if (vfx.type === 'sword_sweep' && vfx.shape) {
        ctx.save();
        var swNow = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : 0;
        var swPhase = vfx.phase || 'calm';
        var shp = vfx.shape;
        if (shp.kind === 'rect') {
          if (swPhase === 'sweep') {
            var swpPulse = 0.5 + 0.5 * Math.sin(swNow * 12);
            ctx.globalAlpha = 0.45 + swpPulse * 0.25;
            ctx.fillStyle = '#e8f4fc';
            ctx.fillRect(shp.x, shp.y, shp.w, shp.h);
            ctx.globalAlpha = 0.9;
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(shp.x, shp.y, shp.w, shp.h);
            // Vệt kiếm khí lướt nhanh
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
            ctx.lineWidth = 3;
            var sweepProg = (swNow * 3.5) % 1;
            var sweepX = shp.x + sweepProg * shp.w;
            ctx.beginPath();
            ctx.moveTo(sweepX - 40, shp.y);
            ctx.lineTo(sweepX + 40, shp.y + shp.h);
            ctx.stroke();
          } else if (swPhase === 'warn') {
            var swWarnPulse = 0.5 + 0.5 * Math.sin(swNow * 8);
            ctx.globalAlpha = 0.20 + swWarnPulse * 0.18;
            ctx.fillStyle = '#b8d8f0';
            ctx.fillRect(shp.x, shp.y, shp.w, shp.h);
            ctx.globalAlpha = 0.75;
            ctx.strokeStyle = '#d0ecf8';
            ctx.lineWidth = 2;
            ctx.strokeRect(shp.x, shp.y, shp.w, shp.h);
          } else {
            var swCalmPulse = 0.5 + 0.5 * Math.sin(swNow * 1.5);
            ctx.globalAlpha = 0.06 + swCalmPulse * 0.04;
            ctx.fillStyle = '#c0d4e4';
            ctx.fillRect(shp.x, shp.y, shp.w, shp.h);
            ctx.globalAlpha = 0.25;
            ctx.strokeStyle = '#b0c8dc';
            ctx.lineWidth = 1;
            ctx.strokeRect(shp.x, shp.y, shp.w, shp.h);
          }
        }
        ctx.restore();
      }

      // Đợt V1 chặng 5: vẽ kiếm cắm xuống sau khi rơi (sword_fall_strike)
      if (vfx.type === 'sword_fall_strike') {
        ctx.save();
        var prog = 1.0 - (vfx.timer / (vfx.duration || 0.5));
        ctx.globalAlpha = Math.max(0, 1.0 - prog);
        // Vòng sáng bùng lên tại điểm cắm
        ctx.fillStyle = '#e8f4fc';
        ctx.beginPath();
        ctx.arc(vfx.x, vfx.y, (vfx.radius || 65) * (0.3 + 0.7 * prog), 0, Math.PI * 2);
        ctx.fill();
        // Thanh kiếm bạc cắm xiên
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(vfx.x - 8, vfx.y - 35);
        ctx.lineTo(vfx.x, vfx.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3b. (Đợt K1) Hiệu ứng mặt đất của engine VFX mới: vòng phù văn, hình
    // motif hệ trên đất, vòng chấn động — vẽ cùng lớp đất như telegraph.
    renderGroundVfx();

    // 4. (Đợt 6) Chiến lợi phẩm được vẽ SAU lớp thực thể (bước 5b) để tán cây tiền cảnh
    // không nuốt mất đế sáng + nhãn tên — vật rơi phải luôn đọc được từ xa.

    // 4b. Vẽ các điểm thu hái (Harvest Nodes)
    if (mapData.harvestNodes) {
      var nowSecH = performance.now() / 1000;
      for (var h = 0; h < mapData.harvestNodes.length; h++) {
        var node = mapData.harvestNodes[h];
        var isReady = nowSecH >= (harvestReadyTimes[node.id] || 0);
        // Đợt 6 (Việc 3 — mục 4): luống linh điền vẽ riêng cho Vườn Linh Dược tông môn
        var isGardenPlot = (currentMapId === 'tong-mon');
        // HERB-CODE: điểm hái dại Miếu Hoang vẽ cụm dại trên mặt đất (không icon bay, không luống)
        var isWildPlot = (currentMapId === 'mieu_hoang');
        // Đợt CHOPWOOD: điểm củi vẽ cây thật (drawChopTree), KHÔNG vẽ chung
        // cụm thảo dược + quầng xanh như điểm hái thuốc nữa.
        var isChopTree = (node.itemId === 'bo-cui');
        if (isGardenPlot) drawGardenPlot(node, isReady, nowSecH, h);
        if (isWildPlot && !isChopTree) drawWildHerb(node, isReady, nowSecH, h);
        if (isChopTree) drawChopTree(node, isReady, nowSecH, h);
        if (isReady && !isChopTree) {
          var bobH = Math.sin(nowSecH * 3 + h) * 3;
          // Quầng linh quang: tâm suy từ sprite (giữa cụm) cho tông môn/miếu.
          var haloH = isGardenPlot
            ? herbHaloPoint(node, true, nowSecH, 'herb-garden', node.y)
            : (isWildPlot ? herbHaloPoint(node, true, nowSecH, 'herb-wild', node.y) : null);
          var haloX = haloH ? haloH.x : node.x;
          var haloY = haloH ? haloH.y : node.y - 12;
          // Note 8: 'thap' bỏ quầng sáng gradient của điểm hái (icon vẫn nhấp nhô như cũ)
          if (currentQuality !== 'thap') {
            ctx.save();
            var gradH = ctx.createRadialGradient(haloX, haloY + bobH, 2, haloX, haloY + bobH, 18);
            gradH.addColorStop(0, 'rgba(124, 232, 152, 0.45)');
            gradH.addColorStop(1, 'rgba(124, 232, 152, 0)');
            ctx.fillStyle = gradH;
            ctx.beginPath();
            ctx.arc(haloX, haloY + bobH, 18, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          // REALHERB 2026-12-26: cây thảo dược mọc thật trên đất (lá/nấm/
          // tinh thể theo món), đung đưa theo gió + tia linh khí, thay
          // icon bay lơ lửng ở các map ngoài Tông Môn/Miếu Hoang (hai map
          // đó giữ sprite HERB-CODE/HERB-GRID đã duyệt của deploy).
          if (!isWildPlot && !isGardenPlot) {
            drawHerbPlant(node.x, node.y + 10, 1.15, h * 3.7, node.itemId, nowSecH);
          }
        } else if (!isGardenPlot && !isWildPlot && !isChopTree) {
          // REALHERB: chưa mọc lại -> mầm hai lá nhỏ trên đất
          drawHerbPlant(node.x, node.y + 8, 0.38, h * 3.7, node.itemId, nowSecH);
        }
      }
      // Đợt LINHME-MAP: Vẽ 32 ô trồng trên map riêng Ruộng Linh Mễ
      if (currentMapId === 'ruong-linh-me') {
        drawTongMonFarmPlots(nowSecH);
      }
      // PLOTFIELD: Vẽ 12 ô Linh Điền trên map Miếu Hoang
      if (currentMapId === 'mieu_hoang') {
        drawLinhDienFieldPlots(nowSecH);
      }
    }

    // 4c. (Đợt N1) Vẽ các điểm hành nghề: icon vật phẩm rơi chính + quầng
    // sáng khi sẵn sàng, chấm mờ khi đang hồi chiêu. Hình điểm riêng chưa
    // có — dùng chung icon vật phẩm trong icons-sheet (ghi nợ hình).
    if (mapData.interactables && typeof window !== 'undefined' && window.GameN1 && window.GameN1.getGatherNodeById) {
      var nowSecN1 = Date.now() / 1000;
      for (var ni = 0; ni < mapData.interactables.length; ni++) {
        var nit = mapData.interactables[ni];
        if (nit.action !== 'n1_gather' || !nit.nodeId) continue;
        var n1node = null;
        try { n1node = window.GameN1.getGatherNodeById(nit.nodeId); } catch (e) { n1node = null; }
        if (!n1node) continue;
        var n1Ready = nowSecN1 >= (n1ReadyTimesStore()[nit.nodeId] || 0);
        if (n1Ready) {
          var bobN = Math.sin(nowSecN1 * 3 + ni) * 3;
          if (currentQuality !== 'thap') {
            ctx.save();
            var gradN = ctx.createRadialGradient(nit.x, nit.y - 12 + bobN, 2, nit.x, nit.y - 12 + bobN, 18);
            gradN.addColorStop(0, 'rgba(255, 233, 168, 0.45)');
            gradN.addColorStop(1, 'rgba(255, 233, 168, 0)');
            ctx.fillStyle = gradN;
            ctx.beginPath();
            ctx.arc(nit.x, nit.y - 12 + bobN, 18, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
          var iconImgN = assets['assets/art/icons-sheet.png'] || assets.icons_sheet;
          var firstDrop = (n1node.drops && n1node.drops[0]) ? n1node.drops[0].itemId : null;
          if (iconImgN && iconImgN.complete && firstDrop) {
            var defN = (monstersAPI && monstersAPI.ITEM_DEFS) ? monstersAPI.ITEM_DEFS[firstDrop] : null;
            var colN = defN ? (defN.iconCol || 0) : 0;
            var rowN = defN ? (defN.iconRow || 0) : 0;
            ctx.drawImage(iconImgN, colN * 32, rowN * 32, 32, 32, nit.x - 12, nit.y - 24 + bobN, 24, 24);
          }
          ctx.save();
          ctx.font = 'bold 12px "Noto Serif", serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineWidth = 3;
          ctx.strokeStyle = 'rgba(10, 12, 8, 0.8)';
          ctx.strokeText(n1node.name, nit.x, nit.y + 16);
          ctx.fillStyle = '#ffe9a8';
          ctx.fillText(n1node.name, nit.x, nit.y + 16);
          ctx.restore();
        } else {
          ctx.save();
          ctx.fillStyle = 'rgba(160, 140, 90, 0.35)';
          ctx.beginPath();
          ctx.arc(nit.x, nit.y, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // 4d. (Đợt SPELLFX-INTEGRATE) Hiệu ứng 4 pháp quyết linh điền — trên mặt
    // đất/luống, dưới thực thể (đúng lớp clip đã dựng: nhân vật vẽ sau, đè lên
    // hiệu ứng). Lính gác + try/catch: lỗi VFX không bao giờ được giết vòng lặp.
    if (typeof window !== 'undefined' && window.GameVFX && window.GameVFX.draw) {
      try { window.GameVFX.draw(ctx); } catch (e) {}
    }

    // Đợt M2: vòng trận đỏ + bàn tay xanh + bẫy + vòng thiền (vẽ dưới đất,
    // trước mọi thực thể).
    renderModauGround();

    // 5. Thu thập toàn bộ thực thể hiển thị và sắp xếp chiều sâu Painter's Algorithm
    var entities = [];

    // Standees
    if (mapData.standees) {
      for (var s = 0; s < mapData.standees.length; s++) {
        (function (std) {
          entities.push({
            type: 'standee',
            baseY: std.baseY,
            draw: function () {
              var sImg = assets[std.asset] || (std.id === 'fallen_log_1' ? assets.fallen_log : (std.id === 'broadleaf_1' || std.id === 'broadleaf_2' || std.id === 'broadleaf_3' ? assets.broadleaf_tree : assets[std.id]));
              if (std.id === 'standee_dan_lo') {
                var isBurning = isDanLoBurning();
                var _danfireDrawn = false;
                if (isBurning && typeof window !== 'undefined' && window.GameDanFire && typeof window.GameDanFire.drawDanLo === 'function') {
                  try { _danfireDrawn = !!window.GameDanFire.drawDanLo(ctx, std, (typeof performance !== 'undefined' ? performance.now() : Date.now())); } catch (e) { _danfireDrawn = false; }
                }
                if (!_danfireDrawn) {
                  var danloAsset = isBurning ? (std.burningAsset || 'assets/art/danlo-burning.png') : (std.asset || 'assets/art/danlo-cold.png');
                  var dImg = assets[danloAsset] || assets[std.asset];
                  if (dImg && dImg.complete && dImg.naturalWidth > 0) {
                    ctx.drawImage(dImg, std.x, std.y, std.w, std.h);
                  } else {
                    drawDanLoProcedural(ctx, std.x, std.y, std.w, std.h, std.feetX, std.feetY, isBurning);
                  }
                }
              } else {
                // REALMAP 2026-12-26: bóng đổ silhouette + AO chân vật +
                // cây uốn cong theo lát, bề rộng suy từ tỉ lệ bitmap thật
                // (hết ép méo theo hộp dữ liệu). Thay cả bóng ellipse theo
                // trunk cũ (fallen_log, decor Bí Cảnh) để không bóng đôi.
                if (std.x + std.w < camera.x - 80 || std.x > camera.x + camera.viewportW + 320 ||
                    std.baseY < camera.y - 60 || std.y > camera.y + camera.viewportH + 80) return;
                if (sImg && sImg.complete && sImg.naturalWidth > 0) drawStandeeReal(std, sImg);
              }
            }
          });
        })(mapData.standees[s]);
      }
    }

    // NPCs
    if (mapData.npcs) {
      for (var n = 0; n < mapData.npcs.length; n++) {
        (function (npc) {
          if (!isNpcActive(npc)) return;
          // Đợt M2: Linh Nhi đang đi theo thì vẽ ở vị trí follower (dưới),
          // không vẽ thêm bản đứng yên tại miếu.
          if (npc.id === 'npc_linhnhi' && modauFollower.init) return;
          entities.push({
            type: 'npc',
            baseY: npc.baseY || npc.feetY,
            draw: function () {
              var nImg = assets[npc.asset] || (npc.id === 'npc_linhnhi' ? assets.linhnhi : null);
              // NPCREAL 2026-12-26: bóng silhouette + AO mềm thay ellipse
              // phẳng. Thích ứng deploy: Linh Nhi vẽ khung rig đổi liên
              // tục nên giữ bóng ellipse cũ (cache silhouette theo asset
              // sẽ đóng băng bóng của khung đầu tiên).
              var isLinhNhiRig = (npc.asset === 'assets/art/npc-linhnhi.png');
              if (!isLinhNhiRig && nImg && nImg.complete && nImg.naturalWidth > 0 && currentQuality !== 'thap') {
                var npcShadow = getStandeeShadow(nImg, npc.asset || npc.id);
                if (npcShadow) {
                  ctx.save(); ctx.globalAlpha = 0.30;
                  ctx.translate(npc.feetX, npc.feetY + 2); ctx.transform(1, 0, -0.38, 0.30, 0, 0);
                  ctx.drawImage(npcShadow, -npc.w / 2, -npc.h, npc.w, npc.h); ctx.restore();
                }
              }
              ctx.save();
              if (isLinhNhiRig) {
                ctx.fillStyle = 'rgba(10, 15, 10, 0.4)';
                ctx.beginPath();
                ctx.ellipse(npc.feetX, npc.feetY, (npc.w / 2) * 0.75, 8, 0, 0, Math.PI * 2);
                ctx.fill();
              } else {
                ctx.translate(npc.feetX, npc.feetY + 2); ctx.scale(1, 0.30);
                var npcAo = ctx.createRadialGradient(0, 0, 3, 0, 0, npc.w * 0.42);
                npcAo.addColorStop(0, 'rgba(6,12,8,0.42)'); npcAo.addColorStop(1, 'rgba(6,12,8,0)');
                ctx.fillStyle = npcAo; ctx.beginPath(); ctx.arc(0, 0, npc.w * 0.42, 0, Math.PI * 2); ctx.fill();
              }
              ctx.restore();

              // Đợt LINHNHI-MOVE (nối 8 hướng): Linh Nhi vẽ bằng khung rig
              // theo hướng đang quay mặt (walk khi đang tuần tra, idle khi
              // đứng, giữ hướng vừa đi tới); khung lỗi/chưa nạp thì lùi về
              // sprite tĩnh gốc. npc_linhnhi_sect (cùng asset) chỉ idle,
              // giữ hướng nam như cũ.
              if (npc.asset === 'assets/art/npc-linhnhi.png') {
                var lnMoving = (performance.now() / 1000 - linhnhiAnim.lastMoveT) < 0.25;
                var lnDir = (npc.id === 'npc_linhnhi_sect') ? 0 : linhnhiAnim.dir;
                nImg = getLinhNhiFrame(npc.id === 'npc_linhnhi_sect' ? false : lnMoving, lnDir) || nImg;
              }
              if (nImg && nImg.complete) {
                // NPCFIX 2026-11-09 "NPC đứng bị vỡ hình": bề rộng vẽ suy từ tỉ lệ của
                // chính bitmap ĐÃ NẠP (naturalWidth/naturalHeight), neo tâm tại feetX,
                // đáy giữ nguyên feetY. GitHub Pages phát Cache-Control max-age=600:
                // sau mỗi đợt deploy đổi khổ ảnh, máy người chơi có thể còn giữ ảnh
                // phiên bản cũ khác tỉ lệ với mapdata mới trong cửa sổ cache — vẽ ép
                // vào hộp (w,h) của dữ liệu sẽ bóp NPC tới 31% (đợt 6B). Vẽ theo tỉ
                // lệ bitmap thật thì mọi cặp (dữ liệu, ảnh) đều đúng hình.
                var npcDrawW = npc.w;
                var npcDrawX = npc.x;
                if (nImg.naturalWidth > 0 && nImg.naturalHeight > 0) {
                  npcDrawW = npc.h * nImg.naturalWidth / nImg.naturalHeight;
                  npcDrawX = (typeof npc.feetX === 'number' ? npc.feetX : npc.x + npc.w / 2) - npcDrawW / 2;
                }
                if (currentQuality === 'thap' || isLinhNhiRig || !(nImg.naturalWidth > 0)) {
                  ctx.drawImage(nImg, npcDrawX, npc.y, npcDrawW, npc.h);
                } else {
                  // NPCREAL: thở + đung đưa tóc/áo theo lát ngang, chân neo
                  // cố định; người chơi tới gần thì NPC nghiêng nhẹ về phía
                  // người chơi. (Linh Nhi rig giữ vẽ thẳng như trên.)
                  var npcT = performance.now() / 1000;
                  var npcPhase = npc.feetX * 0.017 + npc.feetY * 0.011;
                  var breathe = Math.sin(npcT * 1.45 + npcPhase);
                  var npcH2 = npc.h * (1 + breathe * 0.0045);
                  var npcTop = npc.feetY - npcH2;
                  var leanToPlayer = Math.max(-1.6, Math.min(1.6, (player.x - npc.feetX) * 0.008));
                  if (Math.hypot(player.x - npc.feetX, player.y - npc.feetY) > 150) leanToPlayer = 0;
                  var npcSlices = currentQuality === 'trung' ? 12 : 20;
                  for (var ns = 0; ns < npcSlices; ns++) {
                    var nf = 1 - (ns + 0.5) / npcSlices;
                    var swayNpc = (Math.sin(npcT * 1.15 + npcPhase + nf * 1.4) * 0.75 + Math.sin(npcT * 2.35 + npcPhase * 1.7) * 0.28) * nf * nf;
                    var chest = Math.exp(-Math.pow((nf - 0.62) / 0.16, 2)) * breathe * 0.010;
                    var sliceW = npcDrawW * (1 + chest);
                    ctx.drawImage(nImg, 0, ns * nImg.naturalHeight / npcSlices, nImg.naturalWidth, nImg.naturalHeight / npcSlices + 1,
                      npc.feetX - sliceW / 2 + swayNpc + leanToPlayer * nf * nf,
                      npcTop + ns * npcH2 / npcSlices, sliceW, npcH2 / npcSlices + 1);
                  }
                }
              }

              var qTarget = getQuestTargetInfo();
              if (qTarget && qTarget.kind === 'npc' && qTarget.npcId === npc.id) {
                var bobN = Math.sin(performance.now() / 250) * 4;
                drawQuestExclamation(npc.feetX, npc.y - 18 + bobN);
              }

              var dPlayer = Math.hypot(player.x - npc.feetX, player.y - npc.feetY);
              if (dPlayer <= INTERACTION_RANGE || isPlayerInNpcRange(npc)) {
                drawHintChip(npc.feetX, npc.y - 6, 'Nói chuyện');
              }
            }
          });
        })(mapData.npcs[n]);
      }
    }

    // Quái vật
    for (var mIdx = 0; mIdx < fieldMonsters.length; mIdx++) {
      (function (monster) {
        if (monster.state === 'dead') return;
        entities.push({
          type: 'monster',
          baseY: monster.y,
          draw: function () {
            drawMonster(monster);
          }
        });
      })(fieldMonsters[mIdx]);
    }

    // Người chơi Hà Nhân
    // Đợt N2: linh thú đi cùng vẽ bằng sprite thật của loài; khi cưỡi thú
    // vẽ DƯỚI nhân vật (baseY nhỏ hơn) để chủ ngồi lên lưng.
    var petForDraw = getMainPetAlive();
    if (petForDraw && petVisual.init) {
      (function (petDraw) {
        var ridingDraw = !!(player.linhThu && player.linhThu.isRiding && player.linhThu.ridingPetId === petDraw.id);
        entities.push({
          type: 'linh-thu',
          baseY: ridingDraw ? player.y - 1 : petVisual.y,
          draw: function () { drawPet(petDraw); }
        });
      })(petForDraw);
    }
    // Đợt M2: Linh Nhi đi theo vẽ như thực thể theo chiều sâu (chân neo
    // đúng điểm đứng, có dấu ! khi là đích nhiệm vụ).
    if (modauFollower.init) {
      entities.push({
        type: 'linhnhi-follower',
        baseY: modauFollower.y,
        draw: function () { drawLinhNhiFollower(); }
      });
    }
    entities.push({
      type: 'player',
      baseY: player.y,
      draw: function () {
        // Đợt KIẾP VÂN vòng 2/3: bóng chân Ở LẠI mặt đất khi nhân vật bay
        // lên (pha kết độ kiếp) — nhỏ lại và mờ dần theo tỉ lệ độ cao,
        // đúng luật bóng theo độ cao; thân vẽ nhấc lên ở các neo dưới.
        var liftR = Math.max(0, Math.min(1, playerLiftY / TRIB_LIFT_H));
        ctx.save();
        ctx.fillStyle = 'rgba(10, 15, 10, ' + (0.45 * (1 - 0.5 * liftR)).toFixed(3) + ')';
        ctx.beginPath();
        ctx.ellipse(player.x, player.y, 22 * (1 - 0.4 * liftR), 9 * (1 - 0.4 * liftR), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        var isHat = player && player.equipment && equipmentIdOf(player.equipment.head) === 'non-la' && getSettingsCached().hideHat !== true;
        var hatWalk = assets.hanhan_hat_walk;
        var hatIdle = assets.hanhan_hat_idle;

        // Đợt K2: đang diễn khung tung chiêu riêng (Thái Cực Chưởng) thì
        // hình nhân vật lấy từ atlas của chiêu: ô 256×256 neo bằng pivot
        // của gói khung [128, 238], chân bám đúng điểm chân nhân vật;
        // lớp nón trang bị không phủ thêm (khung chiêu đã là hình trọn).
        var tcSheet = assets.thaicuc_atlas;
        if (skillCastAnim && tcSheet && tcSheet.complete && tcSheet.naturalWidth >= 2048) {
          var tcCa = skillCastAnim.def.castAnim;
          var tcScale = (tcCa.displayH || 192) / tcCa.frameH;
          var tcProg = 1 - (skillCastAnim.timer / skillCastAnim.duration);
          var tcFrame = Math.min(skillCastAnim.frames - 1, Math.floor(tcProg * skillCastAnim.frames));
          ctx.drawImage(
            tcSheet,
            tcFrame * tcCa.frameW, skillCastAnim.row * tcCa.frameH, tcCa.frameW, tcCa.frameH,
            player.x - tcCa.pivotX * tcScale, player.y - playerLiftY - tcCa.pivotY * tcScale,
            tcCa.frameW * tcScale, tcCa.frameH * tcScale
          );
          return;
        }

        // Đợt CHARINTEG: ưu tiên bộ sinh hình đã duyệt — đang đi thì diễn
        // Walk chọn khung theo quãng đường đã đi (chân khớp đất như luật
        // đợt 3), đứng yên thì diễn Idle theo nhịp fps của gói khung. Bộ
        // chưa sẵn sàng (thiếu JSON, atlas chưa nạp hoặc sai khổ) thì lùi
        // nguyên về đường sheet cũ ở dưới.
        // Đợt HATLAYER: khi đang trang bị nón (đúng điều kiện isHat của
        // đường cũ) thì phủ thêm lớp nón của bộ sinh hình ngay trên khung
        // vừa vẽ; chưa trang bị thì đầu trần như thiết kế gốc.
        var genDirName = HH_GEN_DIRS[(player.dir || 0) % 8];
        var genDrawn = false;
        var genFrameObj = null;
        // Đợt COSTUMEPREP: mã đồng phục đang mặc (null = Hà Nhân gốc).
        // Chưa nạp đủ thì useCostume=false, render lùi về Hà Nhân và kích
        // nạp lười; không bao giờ vẽ nửa vời.
        var costumeCode = (player && player.outfit && typeof window !== 'undefined' &&
          window.CostumeOutfits && window.CostumeOutfits.isCostumeCode(player.outfit)) ? player.outfit : null;
        var useCostume = false;
        var useCostumeCombat = false;
        if (costumeCode) {
          var CO0 = window.CostumeOutfits;
          useCostume = CO0.isReady(costumeCode, 'idle') && CO0.isReady(costumeCode, 'walk');
          useCostumeCombat = useCostume && CO0.combatReady(costumeCode);
          if (!useCostume || !useCostumeCombat) CO0.ensureCode(costumeCode);
        }
        // Đợt COMBAT-RIG: đang phát dải combat thì vẽ khung combat (kiếm +
        // bao đã nướng sẵn trong khung) thay cho idle/walk, và KHÔNG phủ
        // thêm lớp vũ khí cầm tay. Dải khóa theo hướng lúc ra đòn.
        var combatDrawn = false;
        if (combatAnim) {
          var cDirName = HH_GEN_DIRS[(combatAnim.dir || 0) % 8];
          var cProg = 1 - (combatAnim.timer / combatAnim.duration);
          var cIdx = Math.min(7, Math.max(0, Math.floor(cProg * 8)));
          if (combatAnim.reverse) cIdx = 7 - cIdx;
          if (combatAnim.axe) {
            // Đợt AXE: nhát chặt củi vẽ dải RÌU riêng (hanhan-chop-axe-v1),
            // trước cả nhánh đồng phục — chặt củi luôn hiện rìu, đánh quái
            // (không có cờ axe) vẫn đi nhánh combat kiếm bên dưới.
            var aData = hanhanAxeChopData;
            var aImg = assets['hanhan_chop_axe'];
            if (aData && aImg) {
              var aFrameObj = drawGenFrame(aImg, aData, cDirName, cIdx);
              if (aFrameObj) {
                combatDrawn = true;
                genDrawn = true;
                if (aFrameObj.gx > 0) {
                  var ak = HH_GEN_DISPLAY_H / (aData.charH * aData.scaleFromMaster);
                  lastGripWorld = {
                    x: player.x + (aFrameObj.gx - aFrameObj.px) * ak,
                    y: player.y - playerLiftY + (aFrameObj.gy - aFrameObj.py) * ak,
                    dirName: cDirName
                  };
                }
              }
            }
          } else if (useCostumeCombat) {
            // Ánh xạ combat đồng phục (PROVISIONAL, cần Bui phán): draw -> bao
            // (bao ngược = rút kiếm, bao xuôi = tra kiếm — engine đã đảo
            // chiều dải draw khi thu kiếm), 4 đòn chém/đâm/bổ -> attack chung.
            var cSub = (combatAnim.move === 'draw') ? 'bao' : 'attack';
            var cFrameObj = drawCostumeFrame(costumeCode, 'combat', cSub, cDirName, cIdx);
            if (cFrameObj) {
              combatDrawn = true;
              genDrawn = true;
              // Khung đồng phục không có grip -> không cập nhật
              // lastGripWorld (vệt kiếm dùng vị trí cũ).
            }
          } else {
            var cData = hanhanCombatData[combatAnim.move];
            var cImg = assets['hanhan_combat_' + combatAnim.move];
            if (cData && cImg) {
              var cFrameObj = drawGenFrame(cImg, cData, cDirName, cIdx);
              if (cFrameObj) {
                combatDrawn = true;
                genDrawn = true;
                // Vet kiem SWINGFIX lay tam tu lastGripWorld: cap nhat theo
                // grip do that cua khung combat dang ve (keo lech huong/tam
                // khi don danh doi huong ve phia muc tieu).
                if (cFrameObj.gx > 0) {
                  var ck = HH_GEN_DISPLAY_H / (cData.charH * cData.scaleFromMaster);
                  lastGripWorld = {
                    x: player.x + (cFrameObj.gx - cFrameObj.px) * ck,
                    y: player.y - playerLiftY + (cFrameObj.gy - cFrameObj.py) * ck,
                    dirName: cDirName
                  };
                }
              }
            }
          }
        }
        if (!combatDrawn && playerMoving) {
          var genWalkFrames = hanhanGenData.walk && hanhanGenData.walk.dirs[genDirName];
          var genWalkCount = genWalkFrames ? genWalkFrames.length : 8;
          var genWalkFrame = Math.floor(walkDist / WALK_CYCLE_DIST * genWalkCount) % genWalkCount;
          if (useCostume) {
            genFrameObj = drawCostumeFrame(costumeCode, 'walk', 'walk', genDirName, genWalkFrame);
            genDrawn = !!genFrameObj;
            // Đồng phục: TẮT nón (không có dữ liệu hat cho 25 mã).
            // SMOOTHMOVE chưa áp cho đồng phục: mỗi hướng/khung có thể nằm
            // ở atlas khác nhau (frameFor theo mã) — trộn 4 khung kề cần
            // kiểm riêng, giữ vẽ khung đơn như live.
          } else {
            // SMOOTHMOVE 2026-12-26: nội suy hướng liên tục × pha khung
            // liên tục (pha suy từ quãng đường như luật đợt 3).
            var genWalkPhase = walkDist / WALK_CYCLE_DIST * genWalkCount;
            var genWalkSmooth = drawGenFrameSmooth(
              assets.hanhan_gen_walk, hanhanGenData.walk, genWalkPhase);
            if (genWalkSmooth) {
              genFrameObj = genWalkSmooth.f;
              genDirName = genWalkSmooth.dirName;
              genWalkFrame = genWalkSmooth.frameIdx;
            }
            genDrawn = !!genFrameObj;
            if (genDrawn && isHat) {
              drawGenHat(assets.hanhan_gen_hat, 'walk', genDirName, genWalkFrame, genFrameObj, hanhanGenData.walk);
            }
          }
        } else if (!combatDrawn) {
          var genIdleFrames = hanhanGenData.idle && hanhanGenData.idle.dirs[genDirName];
          var genIdleFps = (genIdleFrames && genIdleFrames[0] && genIdleFrames[0].fps) || 6;
          var genIdleFrame = Math.floor(performance.now() / 1000 * genIdleFps);
          if (useCostume) {
            genFrameObj = drawCostumeFrame(costumeCode, 'idle', 'idle', genDirName, genIdleFrame);
            genDrawn = !!genFrameObj;
            // Đồng phục: TẮT nón (không có dữ liệu hat cho 25 mã).
          } else {
            // SMOOTHMOVE 2026-12-26: idle cũng nội suy hướng × pha khung.
            var genIdlePhase = performance.now() / 1000 * genIdleFps;
            var genIdleSmooth = drawGenFrameSmooth(
              assets.hanhan_gen_idle, hanhanGenData.idle, genIdlePhase);
            if (genIdleSmooth) {
              genFrameObj = genIdleSmooth.f;
              genDirName = genIdleSmooth.dirName;
              genIdleFrame = genIdleSmooth.frameIdx;
            }
            genDrawn = !!genFrameObj;
            if (genDrawn && isHat) {
              drawGenHat(assets.hanhan_gen_hat, 'idle', genDirName, genIdleFrame, genFrameObj, hanhanGenData.idle);
            }
          }
        }

        // Đợt JOYFIX: kiếm trang bị cầm tay trên bộ sinh hình (vẽ ngay sau thân)
        // Đợt GRIPFIX: truyền kèm khung đang vẽ để kiếm bám nắm tay đo thật
        // của đúng khung đó + vá nắm tay phủ lên chuôi sau khi vẽ kiếm.
        // Đợt COMBAT-RIG: đang phát dải combat thì không phủ vũ khí (kiếm
        // đã nướng sẵn trong khung); các nhánh khác giữ nguyên.
        if (genDrawn && !combatDrawn) {
          if (useCostume) {
            // Đồng phục: CẤM dùng grip Hà Nhân (lệch nắm + vá sai atlas —
            // lỗi outfitswap §2.4) — chỉ neo tĩnh, không vá nắm tay.
            drawHeldWeapon(genFrameDest, genDirName,
              playerMoving ? HH_HAND_GEN_WALK : HH_HAND_GEN_IDLE);
          } else {
            drawHeldWeapon(genFrameDest, genDirName,
              playerMoving ? HH_HAND_GEN_WALK : HH_HAND_GEN_IDLE,
              playerMoving
                ? { mode: 'walk', frameIdx: genWalkFrame, img: assets.hanhan_gen_walk, f: genFrameObj }
                : { mode: 'idle', frameIdx: genIdleFrame, img: assets.hanhan_gen_idle, f: genFrameObj });
          }
        }

        var walkSheet = assets.hanhan_walk;
        if (!genDrawn && playerMoving && walkSheet && walkSheet.complete && walkSheet.naturalWidth >= 768) {
          // Đợt 3 (Note 6): khung hình suy từ quãng đường đã đi — chân khớp mặt đất, không trượt theo thời gian
          var sheetCols = Math.max(1, Math.round(walkSheet.naturalWidth / 96));
          var wFrame = Math.floor(walkDist / WALK_CYCLE_DIST * sheetCols) % sheetCols;
          var wFrameY = (player.dir || 0) * 120;
          ctx.drawImage(
            walkSheet,
            wFrame * 96, wFrameY, 96, 120,
            player.x - 48, player.y - playerLiftY - 118, 96, 120
          );
          if (isHat && hatWalk && hatWalk.complete && hatWalk.naturalWidth > 0) {
            var hatCols = Math.max(1, Math.round(hatWalk.naturalWidth / 96));
            var hFrame = Math.floor(walkDist / WALK_CYCLE_DIST * hatCols) % hatCols;
            ctx.drawImage(
              hatWalk,
              hFrame * 96, wFrameY, 96, 120,
              player.x - 48, player.y - playerLiftY - 118, 96, 120
            );
          }
          drawHeldWeapon({ x: player.x - 48, y: player.y - playerLiftY - 118, w: 96, h: 120 }, genDirName, HH_HAND_OLD);
        } else if (!genDrawn && assets.hanhan_idle && assets.hanhan_idle.complete) {
          var frameY = (player.dir || 0) * 120;
          ctx.drawImage(
            assets.hanhan_idle,
            0, frameY, 96, 120,
            player.x - 48, player.y - playerLiftY - 118, 96, 120
          );
          if (isHat && hatIdle && hatIdle.complete && hatIdle.naturalWidth > 0) {
            ctx.drawImage(
              hatIdle,
              0, frameY, 96, 120,
              player.x - 48, player.y - playerLiftY - 118, 96, 120
            );
          }
          drawHeldWeapon({ x: player.x - 48, y: player.y - playerLiftY - 118, w: 96, h: 120 }, genDirName, HH_HAND_OLD);
        }
      }
    });

    // Đợt ONLINE chặng 1: người chơi khác trong cùng map — vẽ như thực thể
    // cùng loại (đúng chiều sâu theo baseY, Painter's sort lo phần còn lại).
    // Tắt hoàn toàn khi không online (remotePlayers rỗng thì không vẽ gì,
    // game đơn không đổi một dòng hành vi).
    for (var rp = 0; rp < remotePlayers.length; rp++) {
      (function (remote) {
        entities.push({
          type: 'remote-player',
          baseY: remote.y,
          draw: function () { drawRemoteFigure(remote); }
        });
      })(remotePlayers[rp]);
    }

    // Sắp xếp Painter's algorithm với tie-break < 4px: vẽ NPC/quái trước player (Brief §8 fix 3)
    entities.sort(function (a, b) {
      if (Math.abs(a.baseY - b.baseY) < 4) {
        if (a.type === 'player' && b.type !== 'player') return 1;
        if (b.type === 'player' && a.type !== 'player') return -1;
      }
      return a.baseY - b.baseY;
    });

    for (var e = 0; e < entities.length; e++) {
      entities[e].draw();
    }

    // MAPLIVE: hạt sống động tiền cảnh (lá/tuyết/lửa/đom đóm theo map)
    drawMapAmbience(performance.now() / 1000, true);

    // 5b. Vẽ chiến lợi phẩm rớt dưới đất — sau lớp thực thể để luôn đọc được (Đợt 6, mục 3)
    for (var g = 0; g < groundDrops.length; g++) {
      drawGroundDrop(groundDrops[g]);
    }

    // 6. Vẽ đạn bay & hiệu ứng trên không (Projectiles & VFX)
    renderCombatVfx();

    // 7. Vẽ chữ sát thương nổi (Floating Numbers)
    renderFloatingTexts();
    renderTribulation(); // Đợt T2: mây kiếp + tia sét độ kiếp vẽ trên cùng lớp thế giới

    // 7b. Biển chỉ tên tại các điểm chuyển map (Đợt 3, Note 4)
    drawGateSigns();

    // 7c. Mũi tên chỉ xuống tại mọi lối vào / điểm chuyển map (Đợt 6 - Việc 1, mục 12)
    drawEntranceArrows();

    // 8. Mũi tên dẫn đường nhiệm vụ (Guidance Arrow)
    var settings = stateAPI ? stateAPI.loadSettings() : null;
    var showArrow = !settings || settings.arrowGuidance !== false;
    if (showArrow && player && player.quests) {
      var qInfo = getQuestTargetInfo();
      if (qInfo && qInfo.stepId !== 'done') {
        if (qInfo.mapId === currentMapId) {
          var destA = resolveQuestDestination(qInfo);
          if (destA) {
            drawGuidanceArrow(player.x, player.y, destA.x, destA.y);
          }
        } else {
          var exitHop = findGuidanceHop(currentMapId, qInfo.mapId);
          if (exitHop && exitHop.target) {
            drawGuidanceArrow(player.x, player.y, exitHop.target.x, exitHop.target.y);
          }
        }
      }
    }

    // 8b. Đợt P2B: điểm tử (47§4) — dấu dưới đất + mũi tên RIÊNG màu xanh
    drawP2BDeathPoint();

    // 8c. Đợt P2H (15§6): điểm đào kho báu trên map — dấu đất xới + chip tên
    // khi lại gần (tới vùng rồi tự tìm; chỉ hiện chữ khi đã ở sát bên).
    drawP2HDigPoint();

    // 8d. Đợt CHOPWOOD: dấu hiệu cây chặt củi (vòng vàng + "!" + nhãn + vạch
    // tiến độ) — vẽ sau thực thể để không bị che.
    drawChopHighlights(performance.now() / 1000);

    // 9. Chip thông báo lối thoát
    if (exitChip.timer > 0) {
      drawExitChip(player.x, player.y - 130, exitChip.text);
    }

    // 9b. Đợt V1 chặng 4: lớp phủ bão cát Hoang Mạc — vẽ TRÊN thực thể
    // (giảm tầm nhìn đúng nghĩa) nhưng dưới màn đen chuyển cảnh.
    drawSandStormOverlay();

    // Đợt M2: trời tối đêm oán linh — phủ tối trên thực thể, dưới màn đen.
    renderModauDarkness();

    // REALMAP: phủ màu + tối viền theo map, dưới màn đen chuyển cảnh
    drawMapGrade();

    // 10. Màn đen chuyển cảnh (Fade)
    if (mapFade.alpha > 0) {
      ctx.save();
      ctx.fillStyle = 'rgba(0, 0, 0, ' + Math.min(1.0, mapFade.alpha) + ')';
      ctx.fillRect(camera.x, camera.y, camera.viewportW, camera.viewportH);
      ctx.restore();
    }

    ctx.restore();

    // 11. Bảng tên cổng cỡ lớn theo không gian màn hình (Đợt 3, Note 4)
    drawSignPlate();

    // 12. Đợt P2B: xám mép màn hình khi gục + ánh sáng hoàn hồn (48§7) —
    // vẽ ở không gian MÀN HÌNH, không thêm ảnh/asset mới.
    drawP2BOverlays();
  }

  /** Điểm tử (47§4): cùng map mới vẽ; mũi tên riêng màu xanh, khác mũi tên nhiệm vụ. */
  function drawP2BDeathPoint() {
    var api = getP2BApi();
    if (!api || !player) return;
    var dp = api.getDeathPoint(player);
    if (!dp || dp.mapId !== currentMapId) return;
    var dist = Math.hypot(player.x - dp.x, player.y - dp.y);
    var pulse = 0.55 + 0.3 * Math.sin(performance.now() / 380);

    ctx.save();
    ctx.strokeStyle = 'rgba(143, 216, 255, ' + pulse.toFixed(3) + ')';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(dp.x, dp.y, 20, 9, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(dp.x, dp.y - 26, 8 + pulse * 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(143, 216, 255, ' + (pulse * 0.35).toFixed(3) + ')';
    ctx.beginPath();
    ctx.arc(dp.x, dp.y - 26, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    drawHintChip(dp.x, dp.y - 58, 'Điểm tử');
    if (player.hp > 0 && dist > 70) {
      drawGuidanceArrow(player.x, player.y, dp.x, dp.y, {
        fill: '#8fd8ff',
        stroke: '#1d4a5d',
        shadow: 'rgba(88, 190, 235, 0.85)'
      });
    }
  }

  /**
   * Đợt P2H (15§6): điểm đào kho báu — chỉ vẽ khi bản đồ đang giữ trỏ đúng
   * map hiện tại. Dấu đất xới bằng hình khối sẵn có của canvas (không thêm
   * asset/hình mới); chữ "Điểm đào" chỉ hiện trong bán kính DIG_HINT_RADIUS.
   */
  function drawP2HDigPoint() {
    if (typeof window === 'undefined' || !window.GameP2H || !player) return;
    var api = window.GameP2H;
    if (!api.getDigSpotForMap) return;
    var spot = api.getDigSpotForMap(currentMapId);
    if (!spot) return;
    var pulse = 0.7 + 0.25 * Math.sin(performance.now() / 420);
    ctx.save();
    // nền đất xới (tối) để dấu nổi trên cỏ/nước
    ctx.fillStyle = 'rgba(52, 38, 20, 0.45)';
    ctx.beginPath();
    ctx.ellipse(spot.x, spot.y, 26, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    // vòng ngoài nhấp nháy
    ctx.strokeStyle = 'rgba(226, 198, 128, ' + pulse.toFixed(3) + ')';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(spot.x, spot.y, 26, 12, 0, 0, Math.PI * 2);
    ctx.stroke();
    // ba vệt đất xới
    ctx.strokeStyle = 'rgba(196, 164, 104, 0.95)';
    ctx.lineWidth = 4;
    for (var i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.moveTo(spot.x + i * 11 - 5, spot.y - 3);
      ctx.lineTo(spot.x + i * 11 + 5, spot.y + 5);
      ctx.stroke();
    }
    ctx.restore();

    var hintR = (api.P2H_CONST && api.P2H_CONST.DIG_HINT_RADIUS) ? api.P2H_CONST.DIG_HINT_RADIUS : 220;
    if (Math.hypot(player.x - spot.x, player.y - spot.y) <= hintR) {
      drawHintChip(spot.x, spot.y - 40, 'Điểm đào');
    }
  }

  /** 48§7: xám dần từ mép vào khi gục, ánh sáng hệ mạnh nhất khi sống dậy. */
  function drawP2BOverlays() {
    var api = getP2BApi();
    if (!api || !player) return;

    var target = player.hp <= 0 ? 1 : 0;
    p2bDeathVignette += (target - p2bDeathVignette) * 0.05;
    if (p2bDeathVignette > 0.01) {
      var w = camera.viewportW;
      var h = camera.viewportH;
      var cx = w / 2;
      var cy = h / 2;
      var g = ctx.createRadialGradient(cx, cy, Math.min(w, h) * 0.22, cx, cy, Math.max(w, h) * 0.62);
      g.addColorStop(0, 'rgba(70, 72, 70, 0)');
      g.addColorStop(1, 'rgba(58, 60, 58, ' + (0.6 * p2bDeathVignette).toFixed(3) + ')');
      ctx.save();
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    if (p2bReviveFx) {
      var t = (performance.now() - p2bReviveFx.start) / p2bReviveFx.dur;
      if (t >= 1) {
        p2bReviveFx = null;
      } else {
        var a = Math.sin(Math.PI * Math.max(0, Math.min(1, t)));
        var sx = (player.x - camera.x) * camera.scale;
        var sy = (player.y - camera.y) * camera.scale;
        var col = p2bReviveFx.color || '#55d882';
        var rg = ctx.createRadialGradient(sx, sy - 20, 4, sx, sy - 20, 90 + t * 70);
        rg.addColorStop(0, 'rgba(255, 255, 255, ' + (0.55 * a).toFixed(3) + ')');
        rg.addColorStop(0.45, p2bHexToRgba(col, 0.35 * a));
        rg.addColorStop(1, p2bHexToRgba(col, 0));
        ctx.save();
        ctx.fillStyle = rg;
        ctx.fillRect(sx - 170, sy - 190, 340, 340);
        ctx.strokeStyle = p2bHexToRgba(col, 0.65 * a);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(sx, sy, 30 + 24 * (1 - a), 12 + 9 * (1 - a), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function p2bHexToRgba(hex, alpha) {
    var h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (!isFinite(n)) return 'rgba(255, 233, 168, ' + alpha + ')';
    var r = (n >> 16) & 255;
    var g = (n >> 8) & 255;
    var b = n & 255;
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
  }

  function getNearestLivingThaoTinh() {
    var nearest = null;
    var minDist = 99999;
    for (var i = 0; i < fieldMonsters.length; i++) {
      var m = fieldMonsters[i];
      if (m.speciesId === 'thao_tinh' && m.state !== 'dead') {
        var d = Math.hypot(player.x - m.x, player.y - m.y);
        if (d < minDist) {
          minDist = d;
          nearest = m;
        }
      }
    }
    return nearest;
  }


  // ================= ĐỢT M2: PHẦN MỞ ĐẦU (KỶ NGUYÊN PHÀM NHÂN) =================
  // Mọi luật + dữ liệu nằm trong js/mo-dau.js; khối này chỉ là phần chạy
  // trong engine: Linh Nhi đi theo, trận Mã Tam, đêm oán linh, bẫy, thiền
  // định, nền Tây Lương + vòng trận vẽ thủ tục. Mọi móc vào hàm cũ đều có
  // comment "// Đợt M2:" tại chỗ móc.
  var modauFollower = { x: 0, y: 0, init: false, facingLeft: false };

  // Đợt LINHNHI-MOVE (nối 8 hướng): chuyển động rig xương Godot cho Linh Nhi
  // (CHƯA NGHIỆM THU). Đủ 8 hướng: nam nạp tĩnh lúc khởi động, 7 hướng
  // còn lại nạp lười theo hướng (xem ensureLinhNhiDirLoaded bên dưới).
  // Waypoint đã kiểm bằng mapdata.isWalkable: cả 4 điểm + 4 chặng đều
  // thông, ngoài baseRect miếu (y<=470), xa cây/đá/bụi; điểm đứng gốc
  // (700,560) là vùng chặn của chính vòng va chạm NPC nên không nằm trên
  // đường tuần tra.
  var LINHNHI_PATROL = {
    waypoints: [[620, 600], [780, 600], [780, 540], [620, 540]],
    index: 0, idleT: 0, speed: 55
  };
  // Mốc thời gian (giây) lần cuối Linh Nhi dịch vị trí — dùng để phân biệt
  // walk/idle ở cả chỗ vẽ NPC đứng, chỗ vẽ follower và chỗ vẽ tuần tra.
  // dir: hướng đang quay mặt (quy ước player.dir: 0 nam, 1 đông-nam,
  // 2 đông, 3 đông-bắc, 4 bắc, 5 tây-bắc, 6 tây, 7 tây-nam) — khi đi thì
  // bằng hướng di chuyển, khi đứng thì giữ hướng vừa đi tới.
  var linhnhiAnim = { lastMoveT: -1000, dir: 0 };
  // Hậu tố tên file theo dir: nam giữ tên cũ (walk-s, idle không hậu tố),
  // 7 hướng mới theo đúng tên file trong assets/art/linhnhi/.
  var LINHNHI_DIR_SUFFIX = ['s', 'se', 'e', 'ne', 'n', 'nw', 'w', 'sw'];
  // Trạng thái nạp lười từng hướng (dir 1..7): 'loading' | 'loaded'.
  // Hướng nam (dir 0) nạp tĩnh trong danh sách preload nên không có ở đây.
  var linhnhiLazyState = {};

  // Nạp lười 12 khung của một hướng (walk 8 + idle 4) khi lần đầu cần tới;
  // cache trong assets theo đúng bí danh getLinhNhiFrame dùng. Khung nào
  // nạp lỗi thì cứ vắng mặt — chỗ chọn khung sẽ lùi về dải nam từng khung.
  function ensureLinhNhiDirLoaded(dir) {
    if (!dir || dir === 0) return;
    if (linhnhiLazyState[dir]) return;
    if (typeof Image === 'undefined') return;
    linhnhiLazyState[dir] = 'loading';
    var suffix = LINHNHI_DIR_SUFFIX[dir];
    var pending = 12;
    var done = function () {
      pending--;
      if (pending <= 0) linhnhiLazyState[dir] = 'loaded';
    };
    var loadOne = function (url, alias) {
      var img = new Image();
      img.onload = function () { assets[alias] = img; done(); };
      img.onerror = function () { done(); };
      img.src = url;
      assets[url] = img;
    };
    var i;
    for (i = 0; i < 8; i++) {
      loadOne('assets/art/linhnhi/linhnhi-walk-' + suffix + '-' + i + '.png',
        'linhnhi_walk_' + suffix + '_' + i);
    }
    for (i = 0; i < 4; i++) {
      loadOne('assets/art/linhnhi/linhnhi-idle-' + suffix + '-' + i + '.png',
        'linhnhi_idle_' + suffix + '_' + i);
    }
  }

  // Chọn khung rig theo trạng thái + hướng: đang đi → walk 8 khung @10fps
  // (frame = floor(t*10)%8); đứng yên → idle 4 khung, mỗi khung 0,6s
  // (vòng 2,4s), dải idle của hướng đang quay mặt. Hướng chưa nạp (đang
  // nạp lười) thì lùi về dải nam để không đứng hình, không lỗi. Trả null
  // khi cả khung hướng lẫn khung nam đều chưa nạp/không có để chỗ vẽ lùi
  // về sprite tĩnh gốc.
  function getLinhNhiFrame(moving, dir) {
    var t = (typeof performance !== 'undefined') ? performance.now() / 1000 : 0;
    var d = (typeof dir === 'number' && dir >= 0 && dir <= 7) ? dir : (linhnhiAnim.dir || 0);
    var suffix = LINHNHI_DIR_SUFFIX[d];
    var key, img;
    if (moving) key = 'linhnhi_walk_' + suffix + '_' + (Math.floor(t * 10) % 8);
    else if (d === 0) key = 'linhnhi_idle_' + (Math.floor(t / 0.6) % 4);
    else key = 'linhnhi_idle_' + suffix + '_' + (Math.floor(t / 0.6) % 4);
    img = assets[key];
    if (img && img.complete && img.naturalWidth > 0) return img;
    if (d !== 0) {
      ensureLinhNhiDirLoaded(d);
      if (moving) key = 'linhnhi_walk_s_' + (Math.floor(t * 10) % 8);
      else key = 'linhnhi_idle_' + (Math.floor(t / 0.6) % 4);
      img = assets[key];
      if (img && img.complete && img.naturalWidth > 0) return img;
    }
    return null;
  }
  var modauSiegeRestTimer = 0;
  var modauCycle = null;
  var modauControlLock = 0;
  var modauExitToastAt = 0;
  var modauMeditating = false;
  var modauMeditateLastHp = 0;
  var modauCycleElems = ['kim', 'thuy', 'moc', 'hoa', 'tho'];
  var tayLuongSpeckles = null;
  var tayLuongBgCanvas = null; // Đợt LIVEFIX: nền Tây Lương vẽ một lần vào canvas đệm, render chỉ drawImage.

  function modauToast(msg) {
    if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast(msg);
  }
  function modauRefreshHUD() {
    if (typeof window !== 'undefined' && window.GameUI) window.GameUI.refreshHUD();
  }
  function modauChime() {
    if (audioAPI) audioAPI.playChime();
  }

  // Điểm tương tác M2 chỉ hiện đúng bước/trạng thái (đọc trường modauStep/
  // modauSteps/modauGate trong mapdata.js). Điểm thường luôn hiện như cũ.
  function modauInteractableVisible(it) {
    if (!it) return true;
    if (!it.modauStep && !it.modauSteps && !it.modauGate) return true;
    var api = getMoDauAPI();
    if (!api || !player) return false;
    var st = api.ensureState(player);
    if (it.modauStep) return st.step === it.modauStep && !st.battle.id;
    if (it.modauSteps) return it.modauSteps.indexOf(st.step) !== -1 && !st.battle.id;
    if (it.modauGate === 'after') return st.gatePassed;
    if (it.modauGate === 'tier2') return st.gatePassed && st.giaVien.tier >= 2;
    if (it.modauGate === 'fakeK2') {
      return api.fakeSectEligible(player) && st.fakeSect.stage === 2 && !st.fakeSect.hasEvidence;
    }
    return true;
  }

  function modauIsDialogueOpen() {
    if (typeof document === 'undefined') return false;
    var dlg = document.getElementById('dialogue-box');
    return !!(dlg && !dlg.classList.contains('hidden'));
  }

  // Linh Nhi đi theo: đuổi theo điểm sau lưng người chơi, dừng khi cách
  // <= 60px hoặc khi hội thoại mở; trong trận/đêm oán linh về vị trí an
  // toàn trong vòng trận; sang map khác thì ở lại miếu (follower tắt).
  function updateLinhNhiFollower(dt) {
    var api = getMoDauAPI();
    if (!api || !player) { modauFollower.init = false; return; }
    var st = api.ensureState(player);
    var active = st.linhNhiFollows && !st.gatePassed &&
      (currentMapId === 'mieu_hoang' || currentMapId === 'tay-luong');
    if (!active) { modauFollower.init = false; return; }
    if (!modauFollower.init) {
      modauFollower.x = player.x - 30;
      modauFollower.y = player.y + 30;
      modauFollower.init = true;
    }
    var tx, ty;
    if ((st.battle.id || st.siege.active) && currentMapId === 'mieu_hoang') {
      tx = 480; ty = 490; // cửa miếu, trong vòng trận
    } else {
      var dv = (typeof DIR_VECTORS !== 'undefined' && DIR_VECTORS[player.dir]) ? DIR_VECTORS[player.dir] : { x: 0, y: 1 };
      tx = player.x - dv.x * 44;
      ty = player.y - dv.y * 44;
    }
    var dx = tx - modauFollower.x, dy = ty - modauFollower.y;
    var dist = Math.hypot(dx, dy);
    var distPlayer = Math.hypot(player.x - modauFollower.x, player.y - modauFollower.y);
    if (modauIsDialogueOpen()) return;
    if ((st.battle.id || st.siege.active) && dist <= 10) return;
    if (!(st.battle.id || st.siege.active) && distPlayer <= 60) return;
    if (dist > 2) {
      var step = Math.min(dist, SPEED * dt);
      modauFollower.x += (dx / dist) * step;
      modauFollower.y += (dy / dist) * step;
      linhnhiAnim.lastMoveT = performance.now() / 1000; // Đợt LINHNHI-MOVE
      linhnhiAnim.dir = getDirFromVelocity(dx, dy); // nối 8 hướng: mặt theo vận tốc
      if (dx < -2) modauFollower.facingLeft = true;
      else if (dx > 2) modauFollower.facingLeft = false;
    }
  }

  // Đợt LINHNHI-MOVE: Linh Nhi tuần tra quanh sân miếu khi không đi theo
  // người chơi. Chỉ chạy ở map Miếu Hoang, tôn trọng questGate (isNpcActive)
  // và dừng hẳn khi thoại mở. Cập nhật feetX/feetY (+ x/y/baseY/standTile)
  // của LINH_NHI — npcs[0] và mapData.linhnhi là CÙNG object nên neo tương
  // tác, dấu "!" và điểm cho ăn bánh bao (getLinhNhiPosition) tự bám theo
  // vị trí thật. Khi follower bật thì patrol dừng; khi tắt thì tiếp tục từ
  // vị trí hiện tại, không nhảy về nhà.
  function updateLinhNhiPatrol(dt) {
    if (!mapData || !mapData.linhnhi) return;
    if (currentMapId !== 'mieu_hoang') return;
    if (modauFollower.init) return;
    if (!isNpcActive(mapData.linhnhi)) return;
    if (modauIsDialogueOpen()) return;
    var ln = mapData.linhnhi;
    if (LINHNHI_PATROL.idleT > 0) {
      LINHNHI_PATROL.idleT -= dt;
      return;
    }
    var wp = LINHNHI_PATROL.waypoints[LINHNHI_PATROL.index];
    var dx = wp[0] - ln.feetX, dy = wp[1] - ln.feetY;
    var dist = Math.hypot(dx, dy);
    if (dist <= 4) {
      LINHNHI_PATROL.index = (LINHNHI_PATROL.index + 1) % LINHNHI_PATROL.waypoints.length;
      LINHNHI_PATROL.idleT = 2.5 + Math.random() * 1.5;
      return;
    }
    var step = Math.min(dist, LINHNHI_PATROL.speed * dt);
    var nx = ln.feetX + (dx / dist) * step;
    var ny = ln.feetY + (dy / dist) * step;
    if (Math.abs(nx - ln.feetX) > 0.5 || Math.abs(ny - ln.feetY) > 0.5) {
      linhnhiAnim.lastMoveT = performance.now() / 1000;
      // Nối 8 hướng: mặt theo vận tốc chặng đang đi; khi idle ở waypoint
      // thì giữ nguyên linhnhiAnim.dir (quay mặt theo hướng vừa đi tới).
      linhnhiAnim.dir = getDirFromVelocity(dx, dy);
    }
    ln.feetX = nx;
    ln.feetY = ny;
    ln.x = ln.feetX - ln.w / 2;
    ln.y = ln.feetY - ln.h;
    ln.baseY = ln.feetY;
    if (ln.standTile) {
      ln.standTile.x = ln.feetX - 24;
      ln.standTile.y = ln.feetY;
    }
  }

  // Vị trí Linh Nhi để kiểm bán kính "Cho Linh Nhi": follower khi đang
  // theo, nếu không thì điểm đứng gốc tại miếu.
  function getLinhNhiPosition() {
    if (modauFollower.init) return { x: modauFollower.x, y: modauFollower.y };
    if (currentMapId === 'mieu_hoang' && mapData && mapData.linhnhi) {
      return { x: mapData.linhnhi.feetX, y: mapData.linhnhi.feetY };
    }
    return null;
  }

  function modauFindWalkable(x, y) {
    if (!mapData || !mapData.isWalkable) return { x: x, y: y };
    if (mapData.isWalkable(x, y)) return { x: x, y: y };
    for (var r = 24; r <= 240; r += 24) {
      for (var a = 0; a < 12; a++) {
        var ang = (Math.PI * 2 * a) / 12;
        var nx = Math.round(x + Math.cos(ang) * r), ny = Math.round(y + Math.sin(ang) * r);
        if (mapData.isWalkable(nx, ny)) return { x: nx, y: ny };
      }
    }
    return { x: x, y: y };
  }

  // ---- Chuỗi Mã Tam ----
  var MODAU_BATTLE_INTROS = {
    matam1: ['Tiểu tử, bó củi của ngươi chỉ đáng ba đồng. Ở thành Tây Lương này, Mã Tam ta nói giá nào thì giá đó!', 'Không phục ư? Tay chân, dạy cho nó một bài học!'],
    matam2: ['Đứng lại! Gà rừng đâu? Ông chủ Mã Tam dặn rồi: hai con gà rừng, thiếu một con cũng không được qua!', 'Không có gà thì để lại nắm đấm vậy! Anh em, lên!'],
    matam3: ['Mã Tam ca bảo rồi: hôm nay không có tiền thì đừng hòng yên thân! Con bé trong miếu kia... cũng phải theo chúng ta đi!', 'Anh em, lên! Đừng để nó chạy!'],
    matam4: ['Tiểu tử, ngươi dám đánh người của ta! Hôm nay ta đích thân tới đây, xem ngươi còn giở trò gì!', 'Lên hết cho ta! Đốt cả cái miếu rách này!']
  };

  function modauTriggerBattle(battleId) {
    var api = getMoDauAPI();
    if (!api || !player) return;
    var st = api.ensureState(player);
    if (st.step !== battleId || st.battle.id) return;
    if (battleId === 'matam2' && stateAPI && stateAPI.countItemInBag(player, 'ga-rung') >= 2) {
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openModauBattlePrep) {
        window.GameUI.openModauBattlePrep('matam2', true);
        return;
      }
    }
    if (battleId === 'matam4') {
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openModauBattlePrep) {
        window.GameUI.openModauBattlePrep('matam4', false);
        return;
      }
    }
    modauShowBattleIntro(battleId);
  }

  function modauShowBattleIntro(battleId) {
    var lines = MODAU_BATTLE_INTROS[battleId];
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openDialogue && lines) {
      window.GameUI.openDialogue({
        id: 'npc_matam_intro_' + battleId,
        name: 'Mã Tam',
        asset: 'assets/art/npc-matam.png',
        portrait: 'assets/art/npc-matam-portrait.png',
        originalW: 320,
        originalH: 560,
        dialogue: lines.slice()
      });
    } else {
      modauBeginBattle(battleId);
    }
  }

  function modauBeginBattle(battleId) {
    var api = getMoDauAPI();
    if (!api || !player || !monstersAPI) return { ok: false };
    var res = api.startBattle(player, battleId);
    if (!res.ok) return res;
    cancelAutoPath(true);
    cancelTravel();
    for (var i = 0; i < res.spawns.length; i++) {
      var sp = modauFindWalkable(res.spawns[i].x, res.spawns[i].y);
      var m = monstersAPI.createMonster(res.spawns[i].speciesId, sp.x, sp.y, sp.x, sp.y, { state: 'aggro', spawnGraceTimer: 0 });
      m._modauBattle = true;
      m._modauNoRespawn = true;
      m.leashDistance = 1200;
      m.mapId = currentMapId;
      fieldMonsters.push(m);
    }
    modauToast('Trận chiến bắt đầu!');
    return { ok: true };
  }

  function modauOnBattleCompleted(nextStep) {
    modauChime();
    modauRefreshHUD();
    if (stateAPI) stateAPI.savePlayer(player);
    if (nextStep === 'kiemtrac') {
      modauToast('Mã Tam rút lui! Tới Đại Điện gặp Chưởng Môn kiểm trắc linh căn.');
      var api = getMoDauAPI();
      if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openDialogue && api) {
        window.GameUI.openDialogue({
          id: 'npc_matam',
          name: 'Mã Tam',
          asset: 'assets/art/npc-matam.png',
          portrait: 'assets/art/npc-matam-portrait.png',
          originalW: 320,
          originalH: 560,
          dialogue: api.MATAM_RETREAT_LINES.slice()
        });
      }
    } else {
      var t = getQuestTargetInfo();
      modauToast(t && t.title ? ('Nhiệm vụ mới: ' + t.title) : 'Thắng trận!');
    }
  }

  function modauGiveChickens() {
    var api = getMoDauAPI();
    if (!api || !player || !stateAPI) return { ok: false, reason: 'no_api' };
    if (stateAPI.countItemInBag(player, 'ga-rung') < 2) {
      return { ok: false, reason: 'no_chickens' };
    }
    stateAPI.removeItemFromBag(player, 'ga-rung', 2);
    var done = api.completeBattle(player, 'matam2');
    if (!done.ok) return done;
    if (stateAPI) stateAPI.savePlayer(player);
    modauChime();
    modauToast('Đã giao 2 Gà Rừng — tay chân Mã Tam bỏ đi.');
    modauRefreshHUD();
    return { ok: true };
  }

  function modauClearScriptedMonsters() {
    fieldMonsters = fieldMonsters.filter(function (m) { return !m._modauBattle && !m._modauSiege; });
  }

  // Hạ quái trong trận/đêm: tiền đồng + đếm kill + kiểm đợt clear.
  function modauOnMonsterDeath(m) {
    var api = getMoDauAPI();
    if (!api || !player) return;
    if (m._modauBattle) {
      if (m.speciesId === 'tay_chan_matam') {
        var coins = api.CONSTANTS.TAY_CHAN_COIN_MIN +
          Math.floor(Math.random() * (api.CONSTANTS.TAY_CHAN_COIN_MAX - api.CONSTANTS.TAY_CHAN_COIN_MIN + 1));
        player.tienDong = (player.tienDong || 0) + coins;
        spawnFloatingText('+' + coins + ' tiền đồng', m.x, m.y - 45, '#ffd76a');
      } else if (m.speciesId === 'ma_tam') {
        player.tienDong = (player.tienDong || 0) + api.CONSTANTS.MATAM_PURSE_COINS;
        spawnFloatingText('Túi Tiền Mã Tam: +20 tiền đồng', m.x, m.y - 45, '#ffd76a');
      }
      var res = api.onEvent(player, 'kill:' + m.speciesId);
      if (res && res.battle && res.battle.completed) {
        modauOnBattleCompleted(res.battle.nextStep);
      } else if (stateAPI) {
        stateAPI.savePlayer(player);
      }
      modauRefreshHUD();
    }
    if (m._modauSiege) {
      api.onEvent(player, 'kill:' + m.speciesId);
      var anyAlive = false;
      for (var i = 0; i < fieldMonsters.length; i++) {
        var fm = fieldMonsters[i];
        if (fm._modauSiege && fm.state !== 'dead' && fm.hp > 0) { anyAlive = true; break; }
      }
      if (!anyAlive) {
        var w = api.onEvent(player, 'siegeWaveClear');
        if (w && w.allCleared) {
          modauStartCycle();
        } else if (w && w.nextWave) {
          modauSiegeRestTimer = api.CONSTANTS.SIEGE_REST_SEC;
          modauToast('Đợt oán linh đã tan — đợt sau tới trong 8 giây!');
        }
        if (stateAPI) stateAPI.savePlayer(player);
      }
    }
  }

  // ---- Bẫy Săn ----
  function modauPlaceTrap() {
    var api = getMoDauAPI();
    if (!api || !player || !stateAPI) return { ok: false, msg: 'Chưa khởi tạo nhân vật' };
    var st = api.ensureState(player);
    if (currentMapId !== 'mieu_hoang') {
      var msgMap = 'Chỉ đặt bẫy được ở Miếu Hoang.';
      modauToast(msgMap);
      return { ok: false, msg: msgMap };
    }
    if (st.step !== 'matam4' && !st.battle.id) {
      var msgStep = 'Bẫy Săn chỉ dùng cho trận giữ miếu.';
      modauToast(msgStep);
      return { ok: false, msg: msgStep };
    }
    if (!stateAPI.hasItemInBag(player, 'bay-san', 1)) {
      var msgNo = 'Không có Bẫy Săn trong túi — mua ở hiệu thuốc thành Tây Lương.';
      modauToast(msgNo);
      return { ok: false, msg: msgNo };
    }
    var res = api.placeTrap(player, player.x, player.y);
    if (!res.ok) {
      var msgMax = 'Đã đặt tối đa 3 bẫy.';
      modauToast(msgMax);
      return { ok: false, msg: msgMax };
    }
    stateAPI.removeItemFromBag(player, 'bay-san', 1);
    if (stateAPI) stateAPI.savePlayer(player);
    modauToast('Đã đặt Bẫy Săn (' + res.count + '/3).');
    modauRefreshHUD();
    return { ok: true, msg: 'Đã đặt Bẫy Săn.' };
  }

  function modauUpdateTraps() {
    var api = getMoDauAPI();
    if (!api || !player || !monstersAPI) return;
    var st = api.ensureState(player);
    if (!st.trapsPlaced || st.trapsPlaced.length === 0) return;
    for (var i = 0; i < fieldMonsters.length; i++) {
      var m = fieldMonsters[i];
      if (m.state === 'dead' || m.hp <= 0) continue;
      if (!m._modauBattle && !m._modauSiege) continue;
      for (var t = 0; t < st.trapsPlaced.length; t++) {
        var tr = st.trapsPlaced[t];
        if (tr.exploded) continue;
        if (Math.hypot(m.x - tr.x, m.y - tr.y) <= api.CONSTANTS.TRAP_TRIGGER_RADIUS) {
          api.explodeTrap(player, t);
          monstersAPI.damageMonster(m, api.CONSTANTS.TRAP_DAMAGE, player);
          m.slowTimer = api.CONSTANTS.TRAP_SLOW_SEC;
          m.slowRatio = api.CONSTANTS.TRAP_SLOW_RATIO;
          spawnFloatingText('Bẫy nổ! -' + api.CONSTANTS.TRAP_DAMAGE, m.x, m.y - 50, '#ffd76a');
          if (m.hp <= 0) handleMonsterDeath(m);
          break;
        }
      }
    }
  }

  // ---- Đêm oán linh ----
  function modauStartSiege() {
    var api = getMoDauAPI();
    if (!api || !player) return { ok: false, reason: 'no_api' };
    var res = api.startSiege(player);
    if (!res.ok) return res;
    cancelAutoPath(true);
    cancelTravel();
    modauSpawnWave(1);
    if (stateAPI) stateAPI.savePlayer(player);
    modauToast('Đêm xuống — oán linh vây miếu! Thủ vững vòng trận!');
    return { ok: true };
  }

  function modauSpawnWave(wave) {
    var api = getMoDauAPI();
    if (!api || !player || !monstersAPI) return;
    var spec = api.getWaveSpec(wave);
    for (var i = 0; i < spec.spawns.length; i++) {
      var sp = modauFindWalkable(spec.spawns[i].x, spec.spawns[i].y);
      var m = monstersAPI.createMonster(spec.spawns[i].speciesId, sp.x, sp.y, sp.x, sp.y, { state: 'aggro', spawnGraceTimer: 0 });
      m._modauSiege = true;
      m._modauNoRespawn = true;
      m.leashDistance = 1200;
      m.mapId = currentMapId;
      fieldMonsters.push(m);
    }
    modauToast('Đợt ' + wave + ': oán linh kéo tới!');
  }

  function modauStartCycle() {
    modauCycle = { t: 0, bursts: 0 };
    modauControlLock = 3;
    spawnFloatingText('Vòng tương sinh...', player.x, player.y - 55, '#ffe9a8');
  }

  function modauPassGate() {
    var api = getMoDauAPI();
    if (!api || !player) return;
    api.passGate(player, stateAPI);
    if (stateAPI) stateAPI.savePlayer(player);
    modauChime();
    modauRefreshHUD();
    modauToast('Qua đêm oán linh! Linh Thạch và Rừng Độc đã mở.');
    if (typeof window !== 'undefined' && window.GameUI && window.GameUI.openDialogue) {
      window.GameUI.openDialogue({
        id: 'modau_inner',
        // Đợt CHARNAME 2026-11-21: đây là lời nội tâm của chính người chơi
        // nên tên người nói phải theo tên đã đặt, không hardcode "Hà Nhân".
        name: (player && player.name) || 'Hà Nhân',
        asset: 'assets/chars/hanhan-face.png',
        originalW: 176,
        originalH: 176,
        dialogue: [
          'Năm dòng khí nhỏ xíu vừa chuyển động trong người ta... Kim sinh Thủy, Thủy sinh Mộc, Mộc sinh Hỏa, Hỏa sinh Thổ, Thổ sinh Kim.',
          'Đây chính là vòng tương sinh ư? Từ đêm nay, ta bắt đầu tu luyện thật rồi!'
        ]
      });
    }
  }

  // ---- Dùng vật phẩm phàm tục ----
  function modauGiveFailMsg(reason) {
    if (reason === 'too_far') return 'Linh Nhi ở xa quá — lại gần trong 200px mới cho được.';
    if (reason === 'linhnhi_not_here') return 'Linh Nhi không ở đây.';
    if (reason === 'mieu_only') return 'Củi Sưởi chỉ đốt tại miếu để sưởi cho Linh Nhi.';
    return 'Không cho được lúc này.';
  }

  function applyModauUse(itemId, target) {
    var api = getMoDauAPI();
    if (!api || !player || !stateAPI) return { ok: false, msg: 'Chưa khởi tạo nhân vật' };
    if (!stateAPI.hasItemInBag(player, itemId, 1)) {
      return { ok: false, msg: 'Không có vật phẩm trong túi đồ.' };
    }
    if (target === 'linhnhi') {
      var pos = getLinhNhiPosition();
      var g = api.giveToLinhNhi(player, itemId, {
        mapId: currentMapId,
        distToLinhNhi: pos ? Math.hypot(player.x - pos.x, player.y - pos.y) : 99999
      });
      if (!g.ok) {
        var msgFail = modauGiveFailMsg(g.reason);
        modauToast(msgFail);
        return { ok: false, msg: msgFail };
      }
      stateAPI.removeItemFromBag(player, itemId, 1);
      stateAPI.savePlayer(player);
      var names = { 'banh-bao': 'Bánh Bao', 'thuoc-cam': 'Thuốc', 'cui-suoi': 'Củi Sưởi' };
      var msg = 'Đã cho Linh Nhi ' + (names[itemId] || itemId) + '.';
      if (g.milestones && g.milestones.length > 0) {
        modauChime();
        msg += ' Linh Nhi muốn kể chuyện — nói chuyện với cô bé nhé.';
      }
      if (g.advanced) {
        var t = getQuestTargetInfo();
        if (t && t.title) msg += ' Nhiệm vụ mới: ' + t.title + '.';
      }
      modauToast(msg);
      modauRefreshHUD();
      return { ok: true, msg: msg };
    }
    var u = api.useForSelf(player, itemId);
    if (!u.ok) {
      var msgSelf = u.reason === 'mieu_only'
        ? 'Củi Sưởi chỉ đốt tại miếu để sưởi cho Linh Nhi.'
        : 'Vật phẩm không thể sử dụng trực tiếp';
      modauToast(msgSelf);
      return { ok: false, msg: msgSelf };
    }
    stateAPI.removeItemFromBag(player, itemId, 1);
    stateAPI.savePlayer(player);
    var msgOk = 'Hồi +' + u.healed + ' Khí Huyết.';
    modauToast(msgOk);
    modauRefreshHUD();
    return { ok: true, msg: msgOk };
  }

  // ---- Gia viên + thiền định ----
  function modauUpgradeGiaVien(tier) {
    var api = getMoDauAPI();
    if (!api || !player || !stateAPI) return { ok: false, reason: 'no_api' };
    var rank = (stateAPI.getRealmRank) ? stateAPI.getRealmRank(player) : 0;
    var check = api.canUpgradeGiaVien(player, tier, {
      boCui: stateAPI.countItemInBag(player, 'bo-cui'),
      daNung: stateAPI.countItemInBag(player, 'da-nung')
    }, rank);
    if (!check.ok) return check;
    var res = api.applyGiaVienUpgrade(player, tier, stateAPI);
    if (res.ok) {
      stateAPI.savePlayer(player);
      modauChime();
      modauToast(tier === 1 ? 'Đã sửa miếu! Điểm nghỉ tại miếu đã mở.' : 'Đã dựng sân thiền! Thiền định tại sân để tích tu vi.');
      modauRefreshHUD();
    }
    return res;
  }

  function modauRestAtTemple() {
    var api = getMoDauAPI();
    if (!api || !player) return { ok: false, reason: 'no_api' };
    var res = api.restAtTemple(player);
    if (res.ok) {
      if (stateAPI) stateAPI.savePlayer(player);
      spawnFloatingText('Khí huyết & Linh lực đầy!', player.x, player.y - 35, '#7ce898');
      modauChime();
      modauToast('Đã nghỉ ngơi tại miếu.');
      modauRefreshHUD();
    }
    return res;
  }

  function modauToggleMeditate() {
    var api = getMoDauAPI();
    if (!api || !player) return { ok: false };
    if (modauMeditating) {
      modauStopMeditation('stop');
      return { ok: true, stopped: true };
    }
    if (currentMapId !== 'mieu_hoang') {
      modauToast('Chỉ thiền định được tại sân thiền ở miếu.');
      return { ok: false, reason: 'wrong_map' };
    }
    var res = api.startMeditation(player);
    if (!res.ok) {
      modauToast('Chưa dựng sân thiền (gia viên nấc 2) thì chưa thiền được.');
      return res;
    }
    modauMeditating = true;
    modauMeditateLastHp = player.hp;
    cancelAutoPath(true);
    cancelTravel();
    modauToast('Đang thiền định — đứng dậy hoặc dính đòn sẽ dừng, giữ phần đã tích.');
    return { ok: true };
  }

  function modauStopMeditation(reason) {
    var api = getMoDauAPI();
    if (!modauMeditating) return false;
    modauMeditating = false;
    if (api) api.stopMeditation(player);
    if (reason === 'hit') modauToast('Dính đòn — thiền định dừng lại.');
    else if (reason === 'move') modauToast('Đứng dậy — thiền định dừng lại, giữ phần đã tích.');
    else modauToast('Dừng thiền định, giữ phần đã tích.');
    return true;
  }

  function modauPickupEvidence() {
    var api = getMoDauAPI();
    if (!api || !player || !stateAPI) return { ok: false };
    var res = api.pickupEvidence(player);
    if (!res.ok) return res;
    stateAPI.addItemToBag(player, 'vat-chung', 1);
    stateAPI.savePlayer(player);
    modauChime();
    modauToast('Nhặt được Vật Chứng: nửa miếng ngọc bội. Mang về giao cho lão già.');
    modauRefreshHUD();
    return { ok: true };
  }

  function modauTalkLaoGia() {
    var api = getMoDauAPI();
    if (!api || !player || !stateAPI) return;
    var res = api.talkLaoGia(player);
    if (!res || !res.ok) return;
    if (res.action === 'give_letter') {
      stateAPI.addItemToBag(player, 'thu-gui', 1);
      modauToast('Nhận Thư Gửi — mang tới Chấp Sự Đường.');
    } else if (res.action === 'accept_k2') {
      modauToast('Nhận việc: tìm vật chứng ở góc tối sau Đại Điện.');
    } else if (res.action === 'deliver_evidence') {
      stateAPI.removeItemFromBag(player, 'vat-chung', 1);
      player.linhThach = (player.linhThach || 0) + res.rewardLt;
      spawnFloatingText('+' + res.rewardLt + ' Linh Thạch', player.x, player.y - 35, '#ffe9a8');
      modauToast('Lão già cảm tạ: nhận ' + res.rewardLt + ' Linh Thạch.');
    }
    stateAPI.savePlayer(player);
    modauChime();
    modauRefreshHUD();
  }

  // Tick M2 mỗi khung: ngày phàm nhân + hao Hộ Muội + nghỉ giữa đợt +
  // vận vòng tương sinh + thiền định.
  function modauTick(dt) {
    var api = getMoDauAPI();
    if (!api || !player) return;
    var st = api.ensureState(player);
    var tk = api.tick(player, dt);
    if (tk && tk.dayChanged) {
      modauToast('Sang ngày ' + st.day + ' — giá củi hôm nay: ' + api.getWoodPrice(player) + ' đồng/bó.');
      modauRefreshHUD();
    }
    if (modauSiegeRestTimer > 0) {
      modauSiegeRestTimer -= dt;
      if (modauSiegeRestTimer <= 0) {
        modauSiegeRestTimer = 0;
        if (st.siege.active && !st.siege.done) modauSpawnWave(st.siege.wave);
      }
    }
    if (modauCycle) {
      modauCycle.t += dt;
      var want = Math.min(5, Math.floor(modauCycle.t / 0.5) + 1);
      while (modauCycle.bursts < want && modauCycle.bursts < 5) {
        spawnReleaseBurst(player.x, player.y - 30, modauCycleElems[modauCycle.bursts], 1);
        modauCycle.bursts++;
      }
      if (modauCycle.t >= api.CONSTANTS.CYCLE_LOCK_SEC) {
        modauCycle = null;
        modauPassGate();
      }
    }
    if (modauMeditating) {
      if (keysDown.up || keysDown.down || keysDown.left || keysDown.right ||
          joystickVector.x !== 0 || joystickVector.y !== 0 ||
          currentPath.length > 0 || autoPath.active) {
        modauStopMeditation('move');
      } else if (player.hp < modauMeditateLastHp) {
        modauStopMeditation('hit');
      } else {
        var mt = api.meditateTick(player, dt, stateAPI);
        modauMeditateLastHp = player.hp;
        if (mt && mt.granted) {
          spawnFloatingText('+' + mt.perPath + ' tu vi mỗi đường', player.x, player.y - 45, '#7ce898');
          modauRefreshHUD();
        }
        if (mt && mt.sessionEnded) {
          modauMeditating = false;
          modauToast('Đã thiền đủ 30 phút của phiên này.');
        }
      }
    }
  }

  // ---- Vẽ thủ tục: nền Tây Lương, vòng trận, bàn tay, bẫy, thiền, đêm ----
  // Đợt LIVEFIX: nền Tây Lương vẽ lại cho đọc như tranh nền thành phố đúng
  // chuẩn game (đường phố lát đá, tường thành mái ngói, đèn lồng, cổng Tây).
  // Quy tắc nền: mọi thứ trông như vật rắn chỉ nằm đúng trên rect va chạm
  // biên của map (tường Bắc/Nam/Đông/Tây, khe cửa Tây y 450–550); giữa map
  // chỉ có mặt đất phẳng (đường, sân, vũng, cỏ) để nhân vật đi xuyên không
  // bị "đi xuyên tường". Vẽ tĩnh một lần vào canvas đệm, render chỉ drawImage.
  function renderTayLuongBg() {
    var w = mapData.width, h = mapData.height;
    if (!tayLuongBgCanvas || tayLuongBgCanvas.width !== w || tayLuongBgCanvas.height !== h) {
      tayLuongBgCanvas = buildTayLuongBgLayer(w, h);
    }
    ctx.drawImage(tayLuongBgCanvas, 0, 0);
  }

  function buildTayLuongBgLayer(w, h) {
    var layer = document.createElement('canvas');
    layer.width = w; layer.height = h;
    var g = layer.getContext('2d');
    var seed = 12345;
    function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }

    // 1. Mặt đất: đất nện ấm + loang tông lớn.
    g.fillStyle = '#8d7c5c';
    g.fillRect(0, 0, w, h);
    for (var p = 0; p < 16; p++) {
      var px = rnd() * w, py = rnd() * h, pr = 90 + rnd() * 190;
      g.fillStyle = rnd() < 0.5 ? 'rgba(160, 138, 104, 0.07)' : 'rgba(119, 104, 74, 0.08)';
      g.beginPath(); g.ellipse(px, py, pr, pr * 0.62, 0, 0, Math.PI * 2); g.fill();
    }

    // 2. Đường chính lát đá ngang y 460–560 + vệt bánh xe + sân tròn phẳng.
    g.fillStyle = '#9a8d72';
    g.fillRect(0, 460, w, 100);
    g.fillStyle = 'rgba(60, 50, 36, 0.35)';
    g.fillRect(0, 460, w, 2); g.fillRect(0, 558, w, 2);
    g.strokeStyle = 'rgba(90, 78, 58, 0.35)'; g.lineWidth = 1.5;
    for (var jx = 23; jx < w; jx += 46) { g.beginPath(); g.moveTo(jx, 462); g.lineTo(jx, 558); g.stroke(); }
    g.beginPath(); g.moveTo(0, 510); g.lineTo(w, 510); g.stroke();
    // Vệt bánh xe lượn nhẹ.
    g.strokeStyle = 'rgba(70, 58, 40, 0.22)'; g.lineWidth = 5;
    for (var r = 0; r < 2; r++) {
      var ry = 488 + r * 44;
      g.beginPath(); g.moveTo(0, ry);
      for (var wx = 0; wx <= w; wx += 200) g.quadraticCurveTo(wx + 100, ry + (r ? -4 : 4), wx + 200, ry);
      g.stroke();
    }
    // Huy hiệu sân tròn DẸT trên mặt đường (tâm ngã tư 800,510).
    g.strokeStyle = '#7d7260'; g.lineWidth = 3;
    g.beginPath(); g.arc(800, 510, 96, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2;
    g.beginPath(); g.arc(800, 510, 72, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(125, 114, 96, 0.55)';
    g.beginPath(); g.arc(800, 510, 10, 0, Math.PI * 2); g.fill();
    for (var t = 0; t < 8; t++) {
      var ta = (t / 8) * Math.PI * 2;
      g.beginPath();
      g.moveTo(800 + Math.cos(ta) * 76, 510 + Math.sin(ta) * 76);
      g.lineTo(800 + Math.cos(ta) * 92, 510 + Math.sin(ta) * 92);
      g.stroke();
    }
    // Vũng nước phẳng.
    g.fillStyle = 'rgba(90, 110, 120, 0.35)';
    g.beginPath(); g.ellipse(300, 700, 46, 15, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(220, 230, 235, 0.25)'; g.lineWidth = 2;
    g.beginPath(); g.ellipse(300, 698, 34, 9, 0, Math.PI * 1.15, Math.PI * 1.85); g.stroke();

    // 3. Hạt sỏi + đá vụn rải (giữ seed cũ cho vân nền ổn định).
    if (!tayLuongSpeckles) {
      tayLuongSpeckles = [];
      var sd = 12345;
      for (var i = 0; i < 220; i++) {
        sd = (sd * 1103515245 + 12345) % 2147483648;
        var sx = sd % 1600;
        sd = (sd * 1103515245 + 12345) % 2147483648;
        var sy = sd % 1000;
        tayLuongSpeckles.push({ x: sx, y: sy, r: 1 + (sd % 3) });
      }
    }
    g.fillStyle = 'rgba(240, 244, 250, 0.5)';
    for (var j = 0; j < tayLuongSpeckles.length; j++) {
      var sp = tayLuongSpeckles[j];
      g.beginPath(); g.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = 'rgba(120, 110, 92, 0.5)';
    for (var pb = 0; pb < 60; pb++) {
      g.beginPath(); g.ellipse(rnd() * w, 45 + rnd() * (h - 90), 1.5 + rnd() * 1.8, 1 + rnd() * 1.2, 0, 0, Math.PI * 2); g.fill();
    }
    // Bụi cỏ dại sát chân tường (phẳng trên đất).
    g.strokeStyle = 'rgba(111, 125, 78, 0.85)'; g.lineWidth = 1.5;
    for (var tu = 0; tu < 42; tu++) {
      var tx, ty;
      var side = Math.floor(rnd() * 4);
      if (side === 0) { tx = rnd() * w; ty = 56 + rnd() * 22; }
      else if (side === 1) { tx = rnd() * w; ty = 922 + rnd() * 24; }
      else if (side === 2) { tx = 56 + rnd() * 22; ty = rnd() * h; }
      else { tx = 1522 + rnd() * 22; ty = rnd() * h; }
      for (var b = -1; b <= 1; b++) {
        g.beginPath(); g.moveTo(tx, ty); g.lineTo(tx + b * 4, ty - 7 - rnd() * 3); g.stroke();
      }
    }

    // 4. Tường thành trên đúng rect va chạm biên (Bắc y 0–40, Nam y 970–1000,
    //    Tây x 0–40, Đông x 1560–1600). Mái ngói + đèn lồng nằm gọn trong dải tường.
    function stoneCourses(x, y, cw, ch, horizontal) {
      g.fillStyle = '#6e675c'; g.fillRect(x, y, cw, ch);
      g.strokeStyle = 'rgba(40, 36, 30, 0.55)'; g.lineWidth = 1.5;
      var step = 13;
      if (horizontal) {
        for (var cy = y + step; cy < y + ch; cy += step) { g.beginPath(); g.moveTo(x, cy); g.lineTo(x + cw, cy); g.stroke(); }
        g.strokeStyle = 'rgba(40, 36, 30, 0.4)';
        for (var cy2 = y; cy2 < y + ch; cy2 += step) {
          var off = ((cy2 / step) % 2) ? 22 : 0;
          for (var vx = x + 24 + off; vx < x + cw; vx += 48) { g.beginPath(); g.moveTo(vx, cy2); g.lineTo(vx, Math.min(cy2 + step, y + ch)); g.stroke(); }
        }
      } else {
        for (var cx = x + step; cx < x + cw; cx += step) { g.beginPath(); g.moveTo(cx, y); g.lineTo(cx, y + ch); g.stroke(); }
      }
    }
    function tileEaveHorizontal(x, y, len) {
      g.fillStyle = '#46564f';
      for (var ex = x; ex < x + len; ex += 18) {
        g.beginPath(); g.arc(ex + 9, y, 9, Math.PI, 0); g.fill();
      }
      g.strokeStyle = 'rgba(95, 114, 104, 0.8)'; g.lineWidth = 1;
      for (var ex2 = x; ex2 < x + len; ex2 += 18) {
        g.beginPath(); g.arc(ex2 + 9, y, 9, Math.PI, 0); g.stroke();
      }
      g.strokeStyle = 'rgba(198, 156, 76, 0.7)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x, y - 11); g.lineTo(x + len, y - 11); g.stroke();
    }
    function lantern(lx, ly) {
      g.fillStyle = '#8a6a1e'; g.fillRect(lx - 4, ly - 12, 8, 3);
      g.fillStyle = '#b03a2a';
      g.beginPath(); g.ellipse(lx, ly - 2, 7, 9, 0, 0, Math.PI * 2); g.fill();
      g.strokeStyle = '#d4a24c'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(lx - 6, ly - 4); g.lineTo(lx + 6, ly - 4); g.stroke();
      g.beginPath(); g.moveTo(lx - 6, ly + 1); g.lineTo(lx + 6, ly + 1); g.stroke();
      g.strokeStyle = '#d4a24c'; g.beginPath(); g.moveTo(lx, ly + 7); g.lineTo(lx, ly + 12); g.stroke();
    }
    // Tường Bắc + răng thành + mái hiên + đèn lồng.
    stoneCourses(0, 0, w, 40, true);
    g.fillStyle = '#7a7268';
    for (var mx = 0; mx < w; mx += 44) g.fillRect(mx, 0, 26, 10);
    tileEaveHorizontal(0, 39, w);
    [200, 520, 840, 1160, 1440].forEach(function (lx) { lantern(lx, 22); });
    // Tường Nam + mái hiên mép trên.
    stoneCourses(0, 970, w, 30, true);
    tileEaveHorizontal(0, 980, w);
    // Tường Tây hai đoạn (chừa khe cửa y 450–550) + tường Đông.
    stoneCourses(0, 0, 40, 450, false);
    stoneCourses(0, 550, 40, 450, false);
    stoneCourses(1560, 0, 40, 1000, false);
    g.strokeStyle = 'rgba(198, 156, 76, 0.7)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(33, 0); g.lineTo(33, 450); g.moveTo(33, 550); g.lineTo(33, 1000); g.stroke();
    g.beginPath(); g.moveTo(1567, 0); g.lineTo(1567, 1000); g.stroke();
    // Cổng Tây: lối đi đất sẫm + trụ đá + đèn lồng trên trụ.
    g.fillStyle = '#6b5d45'; g.fillRect(0, 450, 40, 100);
    g.fillStyle = '#7a7268';
    g.fillRect(6, 436, 28, 26); g.fillRect(6, 538, 28, 26);
    g.strokeStyle = 'rgba(40, 36, 30, 0.6)'; g.lineWidth = 2;
    g.strokeRect(6, 436, 28, 26); g.strokeRect(6, 538, 28, 26);
    lantern(20, 448); lantern(20, 550);
    // Bóng chân tường (mờ dần vào trong, không che đường).
    var shN = g.createLinearGradient(0, 40, 0, 56);
    shN.addColorStop(0, 'rgba(0,0,0,0.20)'); shN.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = shN; g.fillRect(0, 40, w, 16);
    var shS = g.createLinearGradient(0, 970, 0, 954);
    shS.addColorStop(0, 'rgba(0,0,0,0.20)'); shS.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = shS; g.fillRect(0, 954, w, 16);
    var shW = g.createLinearGradient(40, 0, 56, 0);
    shW.addColorStop(0, 'rgba(0,0,0,0.20)'); shW.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = shW; g.fillRect(40, 0, 16, h);
    var shE = g.createLinearGradient(1560, 0, 1544, 0);
    shE.addColorStop(0, 'rgba(0,0,0,0.20)'); shE.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = shE; g.fillRect(1544, 0, 16, h);
    return layer;
  }

  function renderModauGround() {
    var api = getMoDauAPI();
    if (!api || !player) return;
    var st = api.ensureState(player);
    var nowSec = performance.now() / 1000;
    if (st.siege.active && currentMapId === 'mieu_hoang') {
      var C = api.POINTS.SIEGE_CENTER;
      var pulse = 0.5 + 0.5 * Math.sin(nowSec * 2.2);
      ctx.save();
      ctx.strokeStyle = 'rgba(220, 60, 50, ' + (0.55 + pulse * 0.3) + ')';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(C.x, C.y, api.CONSTANTS.SIEGE_CIRCLE_RADIUS, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(220, 60, 50, 0.3)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(C.x, C.y, api.CONSTANTS.SIEGE_CIRCLE_RADIUS - 20, 0, Math.PI * 2);
      ctx.stroke();
      var cols = ['#e8ecf2', '#8be26b', '#7fd4ff', '#ff9a5c', '#e8c56b'];
      for (var k = 0; k < 5; k++) {
        var a = -Math.PI / 2 + k * (Math.PI * 2 / 5);
        ctx.fillStyle = cols[k];
        ctx.beginPath();
        ctx.arc(C.x + Math.cos(a) * api.CONSTANTS.SIEGE_CIRCLE_RADIUS, C.y + Math.sin(a) * api.CONSTANTS.SIEGE_CIRCLE_RADIUS, 7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      for (var hI = 0; hI < api.CONSTANTS.SIEGE_HANDS; hI++) {
        var ha = (Math.PI * 2 * hI) / api.CONSTANTS.SIEGE_HANDS + 0.3;
        var hx = C.x + Math.cos(ha) * 300, hy = C.y + Math.sin(ha) * 300 * 0.85;
        var sway = Math.sin(nowSec * 1.4 + hI * 1.1) * 6;
        var alpha = 0.35 + 0.25 * Math.sin(nowSec * 1.8 + hI);
        ctx.save();
        ctx.strokeStyle = 'rgba(110, 230, 130, ' + alpha + ')';
        ctx.fillStyle = 'rgba(110, 230, 130, ' + (alpha * 0.5) + ')';
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.ellipse(hx + sway * 0.4, hy, 10, 14, 0, 0, Math.PI * 2);
        ctx.fill();
        for (var f = 0; f < 5; f++) {
          var fa = -Math.PI / 2 + (f - 2) * 0.35 + sway * 0.01;
          ctx.beginPath();
          ctx.moveTo(hx + sway * 0.4, hy - 8);
          ctx.lineTo(hx + sway * 0.4 + Math.cos(fa) * 16, hy - 8 + Math.sin(fa) * 16);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    if (st.trapsPlaced && st.trapsPlaced.length > 0 && currentMapId === 'mieu_hoang') {
      for (var t = 0; t < st.trapsPlaced.length; t++) {
        var tr = st.trapsPlaced[t];
        if (tr.exploded) continue;
        ctx.save();
        ctx.strokeStyle = '#c9a86a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(tr.x, tr.y, 12, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(tr.x - 8, tr.y);
        ctx.lineTo(tr.x + 8, tr.y);
        ctx.moveTo(tr.x, tr.y - 8);
        ctx.lineTo(tr.x, tr.y + 8);
        ctx.stroke();
        ctx.restore();
      }
    }
    if (modauMeditating) {
      ctx.save();
      var mp = 0.5 + 0.5 * Math.sin(nowSec * 1.6);
      ctx.strokeStyle = 'rgba(126, 231, 183, ' + (0.4 + mp * 0.3) + ')';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(player.x, player.y, 34, 16, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  function renderModauDarkness() {
    var api = getMoDauAPI();
    if (!api || !player) return;
    var st = api.ensureState(player);
    if (st.siege.active && currentMapId === 'mieu_hoang') {
      ctx.save();
      ctx.fillStyle = 'rgba(6, 8, 20, 0.45)';
      ctx.fillRect(camera.x, camera.y, camera.viewportW, camera.viewportH);
      ctx.restore();
    }
  }

  function drawLinhNhiFollower() {
    // Đợt LINHNHI-MOVE (nối 8 hướng): follower dùng khung rig theo hướng
    // vận tốc (walk/idle theo trạng thái, idle giữ hướng vừa đi tới).
    var lnMovingF = (performance.now() / 1000 - linhnhiAnim.lastMoveT) < 0.25;
    var img = getLinhNhiFrame(lnMovingF, linhnhiAnim.dir) || assets.linhnhi || assets['assets/art/npc-linhnhi.png'];
    ctx.save();
    ctx.fillStyle = 'rgba(10, 15, 10, 0.4)';
    ctx.beginPath();
    ctx.ellipse(modauFollower.x, modauFollower.y, 18, 8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      var w = 118 * img.naturalWidth / img.naturalHeight;
      ctx.drawImage(img, modauFollower.x - w / 2, modauFollower.y - 118, w, 118);
    }
    var qT = getQuestTargetInfo();
    if (qT && qT.kind === 'npc' && qT.npcId === 'npc_linhnhi') {
      drawQuestExclamation(modauFollower.x, modauFollower.y - 136 + Math.sin(performance.now() / 250) * 4);
    }
  }

  // ================= ĐỢT N2: LINH THÚ ĐI CÙNG =================
  function getN2Api() {
    return (typeof window !== 'undefined') ? window.GameLinhThu : null;
  }

  // Thú chính còn sống và đang đi cùng (không gục, không ở chuồng).
  function getMainPetAlive() {
    var n2Api = getN2Api();
    if (!n2Api || !player || !player.linhThu) return null;
    var pet = n2Api.getMainPet(player);
    if (!pet || n2Api.isDown(pet)) return null;
    return pet;
  }

  function anyMonsterAggro() {
    for (var i = 0; i < fieldMonsters.length; i++) {
      var st = fieldMonsters[i].state;
      if (st === 'aggro' || st === 'attack') return true;
    }
    return false;
  }

  function isPetRidingActive() {
    if (!player || !player.linhThu || !player.linhThu.isRiding) return false;
    var pet = getMainPetAlive();
    return !!(pet && player.linhThu.ridingPetId === pet.id);
  }

  // Bám đuổi mượt: thú chạy về điểm đứng sau chủ, dừng êm khi tới gần.
  // Khi cưỡi, thú ở đúng vị trí chủ (vẽ dưới nhân vật).
  function updatePetVisual(dt) {
    var pet = getMainPetAlive();
    if (!pet) { petVisual.init = false; return; }
    var riding = !!(player.linhThu && player.linhThu.isRiding && player.linhThu.ridingPetId === pet.id);
    if (!petVisual.init) {
      petVisual.x = player.x - 34;
      petVisual.y = player.y + 24;
      petVisual.init = true;
    }
    var tx = player.x;
    var ty = player.y;
    if (!riding) { tx = player.x - 34; ty = player.y + 24; }
    var dx = tx - petVisual.x;
    var dy = ty - petVisual.y;
    var dist = Math.hypot(dx, dy);
    var prevX = petVisual.x;
    var prevY = petVisual.y;
    if (riding) {
      petVisual.x = tx;
      petVisual.y = ty;
    } else if (dist > 8) {
      var step = Math.min(dist, 260 * dt);
      petVisual.x += (dx / dist) * step;
      petVisual.y += (dy / dist) * step;
    }
    petVisual.moving = Math.hypot(petVisual.x - prevX, petVisual.y - prevY) > 0.05;
    if (dx < -2) petVisual.facingLeft = true;
    else if (dx > 2) petVisual.facingLeft = false;
    petVisual.animTime += dt;
  }

  // Mục tiêu của thú: mục tiêu của chủ nếu còn trong tầm, nếu không thì
  // quái yếu nhất trong tầm.
  function pickPetTarget() {
    var n2Api = getN2Api();
    var range = n2Api ? n2Api.CONSTANTS.PET_RANGE : 320;
    if (targetMonster && targetMonster.state !== 'dead' && targetMonster.hp > 0) {
      if (Math.hypot(targetMonster.x - petVisual.x, targetMonster.y - petVisual.y) <= range) return targetMonster;
    }
    var weakest = null;
    for (var i = 0; i < fieldMonsters.length; i++) {
      var m = fieldMonsters[i];
      if (m.state === 'dead' || m.hp <= 0) continue;
      if (Math.hypot(m.x - petVisual.x, m.y - petVisual.y) > range) continue;
      if (!weakest || m.hp < weakest.hp) weakest = m;
    }
    return weakest;
  }

  // Thú tự ra chiêu theo hồi chiêu riêng của từng chiêu (PROVISIONAL 2,5s).
  function updatePetCombat(dt) {
    if (harmonyCdLeft > 0) harmonyCdLeft = Math.max(0, harmonyCdLeft - dt);
    for (var k in petSkillCds) if (petSkillCds[k] > 0) petSkillCds[k] -= dt;
    var pet = getMainPetAlive();
    if (!pet || !petVisual.init) return;
    var n2Api = getN2Api();
    if (!n2Api) return;
    var skills = pet.skills || [];
    for (var i = 0; i < skills.length; i++) {
      var name = skills[i];
      if (!(name in petSkillCds)) petSkillCds[name] = i * 0.6; // so le chiêu mới mở
      if (petSkillCds[name] > 0) continue;
      var target = pickPetTarget();
      if (!target) return;
      firePetSkill(pet, target, name);
      petSkillCds[name] = n2Api.CONSTANTS.PET_SKILL_CD;
      return; // một chiêu mỗi khung hình
    }
  }

  // Chiêu thú bay bằng đạn truy đuổi của khung chiêu đã có (projectile
  // không skillId → nhánh dự phòng trong updateProjectiles giải quyết sát
  // thương qua combatAPI + damageMonster + VFX theo hệ).
  function firePetSkill(pet, target, skillName) {
    var n2Api = getN2Api();
    if (!n2Api) return;
    var stats = stateAPI ? stateAPI.deriveStats(player.paths, player.equipment, undefined, player) : { attack: 10 };
    var spec = n2Api.species(pet.speciesId) || { element: 'moc' };
    var raw = n2Api.petDamage(pet, stats.attack);
    projectiles.push({
      kind: 'pet', skillName: skillName,
      x: petVisual.x, y: petVisual.y - 25,
      target: target, speed: 460, raw: raw, element: spec.element, trail: []
    });
    spawnReleaseBurst(petVisual.x, petVisual.y - 30, spec.element, 1);
  }

  // Vẽ thú bằng đúng đường vẽ sprite của loài trong SPECIES: cùng sheet,
  // cùng hàng khung (0 idle 2 khung, 1 walk 4 khung), cùng alias khóa nạp.
  // Mốc lột xác thể hiện bằng tỉ lệ vẽ + vòng hào quang (PROVISIONAL).
  // Không vẽ thanh máu quái.
  function drawPet(pet) {
    var n2Api = getN2Api();
    var spec = monstersAPI ? monstersAPI.SPECIES[pet.speciesId] : null;
    if (!spec) return;
    var scale = n2Api ? n2Api.drawScaleForStage(pet.stage) : 1;
    var halo = n2Api ? n2Api.haloForStage(pet.stage) : 'none';
    var x = petVisual.x;
    var y = petVisual.y;
    var elemColors = { moc: '#8be26b', thuy: '#7fd4ff', hoa: '#ff9a5c', tho: '#e8c56b', kim: '#e8ecf2' };
    var haloColor = elemColors[spec.element] || '#8be26b';

    if (halo !== 'none') {
      ctx.save();
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = halo === 'glow' ? 2.2 : 1.4;
      ctx.shadowColor = haloColor;
      ctx.shadowBlur = qualityShadow(halo === 'glow' ? 12 : 6);
      ctx.globalAlpha = halo === 'glow' ? 0.9 : 0.55;
      ctx.beginPath();
      ctx.ellipse(x, y, Math.max(30, spec.cellW * scale * 0.36), Math.max(11, spec.cellW * scale * 0.11), 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.fillStyle = 'rgba(8, 12, 8, 0.52)';
    ctx.beginPath();
    ctx.ellipse(x, y, 31 * scale, 11 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    var sheetKey = pet.speciesId + '_sheet';
    var sheet = assets[sheetKey];
    if (!sheet) {
      var aliasKey = { thao_tinh: 'thaotinh_sheet', nhen_xanh: 'nhenxanh_sheet', co_thu_yeu: 'cothuye_sheet' }[pet.speciesId];
      if (aliasKey) sheet = assets[aliasKey];
    }
    if (sheet && sheet.complete) {
      var cellW = spec.cellW;
      var cellH = spec.cellH;
      var row = petVisual.moving ? 1 : 0;
      var col = row === 0 ? Math.floor(petVisual.animTime * 2.5) % 2 : Math.floor(petVisual.animTime * 6.0) % 4;
      var bobY = row === 0 ? Math.sin(petVisual.animTime * 2.4) * 2.4 : -Math.abs(Math.sin(petVisual.animTime * 6.0)) * 2;
      var dw = cellW * scale;
      var dh = cellH * scale;
      ctx.save();
      if (petVisual.facingLeft) {
        ctx.translate(x, y);
        ctx.scale(-1, 1);
        ctx.drawImage(sheet, col * cellW, row * cellH, cellW, cellH, -spec.feetOffsetX * scale, -spec.feetOffsetY * scale - bobY, dw, dh);
      } else {
        ctx.drawImage(sheet, col * cellW, row * cellH, cellW, cellH, x - spec.feetOffsetX * scale, y - spec.feetOffsetY * scale - bobY, dw, dh);
      }
      ctx.restore();
    }

    if (halo === 'glow') {
      ctx.save();
      for (var sp = 0; sp < 3; sp++) {
        var ang = petVisual.animTime * 0.9 + sp * (Math.PI * 2 / 3);
        ctx.fillStyle = haloColor;
        ctx.globalAlpha = 0.75;
        ctx.beginPath();
        ctx.arc(x + Math.cos(ang) * 40 * scale, y - 60 * scale + Math.sin(ang * 1.7) * 12, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // Trạng thái nút Thuần Phục cho UI (lý do thiếu rõ ràng).
  function getTameState() {
    var n2Api = getN2Api();
    if (!n2Api || !player) return { available: false, reason: 'Chưa sẵn sàng.' };
    var m = targetMonster;
    if (!m || m.state === 'dead' || m.hp <= 0) return { available: false, reason: 'Chưa chọn quái.' };
    var check = n2Api.canTame(m);
    if (!check.ok) return { available: false, reason: check.reason };
    var hpRatio = m.hp / m.maxHp;
    if (hpRatio > n2Api.CONSTANTS.TAME_MAX_HP_RATIO) {
      return { available: false, reason: 'Quái chưa đủ yếu (còn ' + Math.ceil(hpRatio * 100) + '% máu, cần ≤20%).' };
    }
    if (!stateAPI || !stateAPI.hasItemInBag(player, 'linh-thu-hoan', 1)) {
      return { available: false, reason: 'Thiếu Linh Thú Hoàn (gặp Tuần Thú Sư ở tông môn).' };
    }
    var baitId = n2Api.BAIT_MAP[m.element];
    if (baitId && !stateAPI.hasItemInBag(player, baitId, 1)) {
      var baitDef = monstersAPI && monstersAPI.ITEM_DEFS ? monstersAPI.ITEM_DEFS[baitId] : null;
      return { available: false, reason: 'Thiếu mồi hợp hệ: ' + (baitDef ? baitDef.name : baitId) + '.' };
    }
    return { available: true, reason: '', monster: m, hpRatio: hpRatio, chance: n2Api.tamingChance(hpRatio, 0, true) };
  }

  function attemptTame() {
    var n2Api = getN2Api();
    if (!n2Api || !player) return { ok: false, msg: 'Chưa sẵn sàng.' };
    var st = getTameState();
    if (!st.available) {
      if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast(st.reason);
      return { ok: false, msg: st.reason };
    }
    var m = st.monster;
    var baitId = n2Api.BAIT_MAP[m.element];
    // Trừ THẬT Linh Thú Hoàn + mồi khỏi túi trước khi roll — thất bại vẫn mất.
    stateAPI.removeItemFromBag(player, 'linh-thu-hoan', 1);
    if (baitId) stateAPI.removeItemFromBag(player, baitId, 1);
    var rank = (stateAPI && stateAPI.getRealmRank) ? stateAPI.getRealmRank(player) : 1;
    var res = n2Api.tame(player, m, {
      hoans: 1, bait: true, hpRatio: st.hpRatio,
      levelGap: rank - (m.level || 1), roll: Math.random()
    });
    if (res.ok) {
      // Quái biến khỏi bãi, không tính hạ quái/không rơi đồ.
      var idx = fieldMonsters.indexOf(m);
      if (idx >= 0) fieldMonsters.splice(idx, 1);
      if (targetMonster === m) targetMonster = null;
      if (stateAPI) stateAPI.savePlayer(player);
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Thuần phục thành công! ' + ((n2Api.species(m.speciesId) || {}).name || 'Linh thú') + ' đã thành linh thú con.');
        if (window.GameUI.openLinhThu) window.GameUI.openLinhThu();
      }
      return { ok: true, pet: res.pet };
    }
    if (stateAPI) stateAPI.savePlayer(player);
    var msg = res.reason + (res.consumedHoan ? ' Đã mất 1 Linh Thú Hoàn.' : '');
    if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast(msg);
    return { ok: false, msg: msg };
  }

  function getHarmonyState() {
    var n2Api = getN2Api();
    if (!n2Api || !player) return { ready: false, reason: 'Chưa sẵn sàng.' };
    var pet = getMainPetAlive();
    if (!pet) return { ready: false, reason: 'Chưa có thú đi cùng.' };
    if (!n2Api.canHarmony(pet)) return { ready: false, reason: 'Hảo cảm chưa đủ 60 (đang ' + Math.floor(pet.affection || 0) + ').' };
    if (harmonyCdLeft > 0) return { ready: false, reason: 'Hợp kích đang hồi (' + Math.ceil(harmonyCdLeft) + 's).', cdLeft: harmonyCdLeft };
    return { ready: true, reason: '', pet: pet };
  }

  // Hợp kích: đúng một chiêu ký danh theo cặp hệ thú–chủ, mạnh nhất khi hệ
  // thú tương sinh đường mạnh nhất của chủ (tính trong GameLinhThu).
  function harmonyStrike() {
    var n2Api = getN2Api();
    if (!n2Api || !player) return { ok: false, msg: 'Chưa sẵn sàng.' };
    var st = getHarmonyState();
    if (!st.ready) {
      if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast(st.reason);
      return { ok: false, msg: st.reason };
    }
    var pet = st.pet;
    var target = null;
    if (targetMonster && targetMonster.state !== 'dead' && targetMonster.hp > 0) target = targetMonster;
    else {
      var best = null;
      for (var i = 0; i < fieldMonsters.length; i++) {
        var m = fieldMonsters[i];
        if (m.state === 'dead' || m.hp <= 0) continue;
        var d = Math.hypot(m.x - player.x, m.y - player.y);
        if (d <= 380 && (!best || d < best.d)) best = { m: m, d: d };
      }
      target = best ? best.m : null;
    }
    if (!target) {
      if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast('Không có mục tiêu trong tầm hợp kích.');
      return { ok: false, msg: 'Không có mục tiêu.' };
    }
    var stats = stateAPI ? stateAPI.deriveStats(player.paths, player.equipment, undefined, player) : { attack: 10 };
    var ownerElem = n2Api.strongestPath(player);
    var spec = n2Api.species(pet.speciesId) || { element: 'moc' };
    var dmg = n2Api.harmonyDamage(pet, stats.attack, ownerElem);
    var skillName = n2Api.harmonySkillName(spec.element, ownerElem);
    projectiles.push({
      kind: 'pet', skillName: skillName, harmony: true,
      x: petVisual.x, y: petVisual.y - 25,
      target: target, speed: 560, raw: dmg, element: spec.element, trail: []
    });
    spawnReleaseBurst(petVisual.x, petVisual.y - 30, spec.element, 3);
    spawnFloatingText(skillName + '!', petVisual.x, petVisual.y - 70, '#ffe9a8');
    harmonyCdLeft = n2Api.CONSTANTS.HARMONY_CD;
    return { ok: true, skillName: skillName, damage: dmg };
  }

  // Phím/nút nhanh cưỡi/xuống thú (phím R + nút trong bảng thú).
  function toggleRideQuick() {
    var n2Api = getN2Api();
    if (!n2Api || !player || !player.linhThu) return;
    var s = n2Api.ensureState(player);
    if (s.isRiding) {
      n2Api.dismount(s);
      if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast('Đã xuống thú.');
    } else {
      var pet = getMainPetAlive();
      if (!pet) {
        if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast('Chưa có thú đi cùng để cưỡi.');
        return;
      }
      var rank = (stateAPI && stateAPI.getRealmRank) ? stateAPI.getRealmRank(player) : 1;
      if (n2Api.mount(s, pet.id, rank)) {
        if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast('Đã cưỡi linh thú — tốc độ tăng ngoài trận.');
      } else {
        if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast('Chưa cưỡi được: cần Luyện Khí hậu kỳ (rank 7+) và thú khỏe.');
      }
    }
    if (stateAPI) stateAPI.savePlayer(player);
  }

  function drawMonster(m) {
    var spec = monstersAPI.SPECIES[m.speciesId];
    if (!spec) return;

    // Đợt 3 (Note: độ rõ của quái ở cỡ điện thoại): vũng sáng ấm sau lưng quái
    // giúp quái xanh tách khỏi nền lá xanh — nhận ra là SINH VẬT ngay, không cần thanh máu.
    // Note 8: chất lượng 'thap' bỏ gradient này (tốn GPU nhất) — quái vẫn có bóng + viền.
    if (currentQuality !== 'thap') {
      ctx.save();
      var poolR = m.isElite ? 120 : 62;
      var poolGrad = ctx.createRadialGradient(m.x, m.y - 20, 4, m.x, m.y - 20, poolR);
      poolGrad.addColorStop(0, m.isElite ? 'rgba(255, 225, 150, 0.34)' : 'rgba(255, 240, 190, 0.26)');
      poolGrad.addColorStop(1, 'rgba(255, 240, 190, 0)');
      ctx.fillStyle = poolGrad;
      ctx.beginPath();
      ctx.arc(m.x, m.y - 20, poolR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // REALMON 2026-12-26: vòng ngũ hành theo hệ của quái; boss thêm vòng
    // phù văn đứt xoay (thay vòng xanh cố định của Brief §4 & Hồ sơ 36/49)
    if (m.isElite) {
      var elemColor = { moc: '#55d882', hoa: '#ff7a3c', thuy: '#4fc3ff', kim: '#ffd978', tho: '#d8a860' }[spec.element] || '#55d882';
      var ringW = Math.max(75, Math.round(spec.cellW * (spec.drawScale || 1) * 0.38));
      var ringH = Math.max(26, Math.round(spec.cellW * (spec.drawScale || 1) * 0.12));
      ctx.save();
      ctx.strokeStyle = elemColor;
      ctx.globalAlpha = 0.75 + 0.25 * Math.sin(m.animTime * 2.2);
      ctx.lineWidth = m.isBoss ? 2.6 : 1.8;
      ctx.shadowColor = elemColor;
      ctx.shadowBlur = qualityShadow(10);
      ctx.beginPath();
      ctx.ellipse(m.x, m.y, ringW, ringH, 0, 0, Math.PI * 2);
      ctx.stroke();
      if (m.isBoss && currentQuality !== 'thap') {
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 2;
        ctx.setLineDash([14, 10]);
        ctx.lineDashOffset = -m.animTime * 26;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y, ringW * 1.14, ringH * 1.14, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }

    // REALMON: AO tiếp xúc mềm (gradient) thay ellipse phẳng cứng
    // (Đợt 4A: bề rộng bóng tinh anh/boss tỉ lệ theo bề rộng sprite)
    var shadowW = m.isElite ? Math.max(70, Math.round(spec.cellW * (spec.drawScale || 1) * 0.36)) : 31;
    ctx.save();
    ctx.translate(m.x, m.y + 2);
    ctx.scale(1, 0.32);
    var aoM = ctx.createRadialGradient(0, 0, shadowW * 0.15, 0, 0, shadowW);
    aoM.addColorStop(0, 'rgba(6,12,8,0.50)');
    aoM.addColorStop(0.65, 'rgba(6,12,8,0.22)');
    aoM.addColorStop(1, 'rgba(6,12,8,0)');
    ctx.fillStyle = aoM;
    ctx.beginPath(); ctx.arc(0, 0, shadowW, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    // Sprite quái vật từ sheet đã keyout
    // LƯU Ý (bài học Đợt 3): khóa nạp trước là thaotinh_sheet/nhenxanh_sheet/cothuye_sheet,
    // KHÔNG khớp speciesId + '_sheet' — từng làm sprite quái không bao giờ được vẽ.
    var sheetKey = m.speciesId + '_sheet';
    var sheet = assets[sheetKey];
    if (!sheet) {
      var aliasKey = { thao_tinh: 'thaotinh_sheet', nhen_xanh: 'nhenxanh_sheet', co_thu_yeu: 'cothuye_sheet' }[m.speciesId];
      if (aliasKey) sheet = assets[aliasKey];
    }
    if (sheet && sheet.complete) {
      var cellW = spec.cellW;
      var cellH = spec.cellH;
      var row = m.animRow || 0;
      var col = 0;

      // Tính khung hình hoạt ảnh theo hàng.
      // Đợt M2MERGE: loài khai frameCounts (sheet mượt 8 cột) phát hết khung
      // của nó; loài không khai giữ đúng số khung cũ (2/4/3/2/3) — sheet cũ
      // chỉ có 4 cột nên KHÔNG được đổi hằng số toàn cục.
      var fc = spec.frameCounts || {};
      var nIdle = fc.idle || 2, nWalk = fc.walk || 4, nAtk = fc.attack || 3,
          nHit = fc.hit || 2, nDeath = fc.death || 3;
      if (row === 0) col = Math.floor(m.animTime * 2.5) % nIdle; // Idle
      else if (row === 1) col = Math.floor(m.animTime * 6.0) % nWalk; // Walk
      else if (row === 2) col = Math.floor(m.animTime * 5.0) % nAtk; // Attack
      else if (row === 3) col = Math.floor(m.animTime * 4.0) % nHit; // Hit
      else if (row === 4) col = Math.min(nDeath - 1, Math.floor(m.deathTimer * 3.0)); // Death, giữ khung cuối

      // Đợt 4A: đang diễn chiêu boss -> phát skill-sheet (1 hàng x 4 cột), không nhún thở
      var skillSheetImg = (m.skillAnimTimer > 0) ? assets[m.speciesId + '_skill_sheet'] : null;
      var inSkillAnim = !!(skillSheetImg && skillSheetImg.complete);
      if (inSkillAnim) {
        sheet = skillSheetImg;
        row = 0;
        col = Math.min(3, Math.floor((0.85 - Math.max(0, m.skillAnimTimer)) / 0.85 * 4));
      }

      // Đợt 3: biên độ nhún thở/idle phải đọc được ở cỡ điện thoại
      var bobY = 0;
      if (!inSkillAnim) {
        if (row === 0) bobY = Math.sin(m.animTime * 2.4 + (m.x % 7)) * (m.isElite ? 3.5 : 2.4);
        else if (row === 1) bobY = -Math.abs(Math.sin(m.animTime * 6.0)) * 2;
      }

      // REALMON: bóng đổ dài theo đúng khung hình quái (cache silhouette
      // từng khung; khóa gồm cả hàng/cột nên sheet 8 cột của deploy cũng
      // đúng bóng từng khung)
      if (currentQuality !== 'thap' && row !== 4) {
        var shKey = m.speciesId + (inSkillAnim ? '_skill' : '') + '_' + row + '_' + col;
        var mShadow = monsterShadowCache[shKey];
        if (!mShadow) {
          var sc2 = document.createElement('canvas');
          sc2.width = Math.max(16, Math.round(cellW / 4));
          sc2.height = Math.max(16, Math.round(cellH / 4));
          var sg = sc2.getContext('2d');
          sg.drawImage(sheet, col * cellW, row * cellH, cellW, cellH, 0, 0, sc2.width, sc2.height);
          sg.globalCompositeOperation = 'source-in';
          sg.fillStyle = 'rgb(8,14,10)';
          sg.fillRect(0, 0, sc2.width, sc2.height);
          sg.globalCompositeOperation = 'destination-out';
          var sgrad = sg.createLinearGradient(0, 0, 0, sc2.height);
          sgrad.addColorStop(0, 'rgba(0,0,0,0.85)');
          sgrad.addColorStop(0.55, 'rgba(0,0,0,0.35)');
          sgrad.addColorStop(1, 'rgba(0,0,0,0)');
          sg.fillStyle = sgrad;
          sg.fillRect(0, 0, sc2.width, sc2.height);
          monsterShadowCache[shKey] = mShadow = sc2;
        }
        ctx.save();
        ctx.globalAlpha = 0.27;
        ctx.translate(m.x, m.y + 2);
        ctx.transform(1, 0, -0.38, 0.30, 0, 0);
        if (m.facingLeft) ctx.scale(-1, 1);
        ctx.drawImage(mShadow, -spec.feetOffsetX, -spec.feetOffsetY, cellW, cellH);
        ctx.restore();
      }
      // REALMON: thở phồng/xẹp nhẹ neo tại chân (idle) + nhún bước (walk);
      // lật X khi di chuyển sang trái gộp vào cùng phép biến đổi.
      var breath = 0;
      if (!inSkillAnim && row === 0) breath = Math.sin(m.animTime * 2.4 + (m.x % 7)) * 0.013;
      else if (!inSkillAnim && row === 1) breath = Math.sin(m.animTime * 6.0) * 0.010;
      ctx.save();
      ctx.translate(m.x, m.y);
      ctx.scale((m.facingLeft ? -1 : 1) * (1 - breath * 0.6), 1 + breath);
      ctx.drawImage(
        sheet,
        col * cellW, row * cellH, cellW, cellH,
        -spec.feetOffsetX, -spec.feetOffsetY - bobY, cellW, cellH
      );
      ctx.restore();

      // Đợt 3: tinh anh có bào tử sáng bay quanh — dấu hiệu "sinh vật" không lẫn với cây nền
      if (m.isElite && row !== 4) {
        ctx.save();
        for (var sp = 0; sp < 3; sp++) {
          var ang = m.animTime * 0.9 + sp * (Math.PI * 2 / 3);
          var spx = m.x + Math.cos(ang) * 58;
          var spy = m.y - 95 + Math.sin(ang * 1.7) * 16;
          ctx.fillStyle = 'rgba(150, 255, 170, 0.75)';
          ctx.beginPath();
          ctx.arc(spx, spy, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // Thanh máu trên đầu quái (Elite: thanh dài hơn + bảng tên)
    drawMonsterHpBar(m, spec);
  }

  function drawMonsterHpBar(m, spec) {
    var barW = m.isBoss ? 150 : (m.isElite ? 100 : 42);
    var barH = m.isElite ? 7 : 4;
    var topY = m.y - spec.feetOffsetY - (m.isElite ? 22 : 12);
    var leftX = m.x - barW / 2;

    // Tên quái tinh anh
    if (m.isElite) {
      ctx.save();
      ctx.font = 'bold 12px "Noto Serif", serif';
      ctx.fillStyle = '#ffe9a8';
      ctx.textAlign = 'center';
      ctx.shadowColor = '#000000';
      ctx.shadowBlur = qualityShadow(4);
      ctx.fillText(m.name, m.x, topY - 5);
      // P2D (J3): bot luận võ có tông môn thì vẽ thêm dòng tông môn trên tên.
      // Quái thường không có sectName nên không đổi cách vẽ.
      if (m.sectName) {
        ctx.font = '11px "Noto Serif", serif';
        ctx.fillStyle = '#cfe3ff';
        ctx.fillText(m.sectName, m.x, topY - 19);
      }
      ctx.restore();
    }

    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
    ctx.fillRect(leftX - 1, topY - 1, barW + 2, barH + 2);

    var hpRatio = Math.max(0, m.hp / m.maxHp);
    ctx.fillStyle = m.isElite ? '#e8a53c' : '#e84545';
    ctx.fillRect(leftX, topY, barW * hpRatio, barH);
    ctx.restore();

    // Đợt 6 (mục 15, hồ sơ 28): hiện số máu chính xác khi bật
    if (getSettingsCached().showMonsterHpText === true) {
      ctx.save();
      ctx.font = 'bold 10px "Be Vietnam Pro", sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.shadowColor = '#000000';
      ctx.shadowBlur = qualityShadow(3);
      ctx.fillText(Math.max(0, Math.ceil(m.hp)) + '/' + m.maxHp, m.x, topY - 3);
      ctx.restore();
    }

    // Đợt 6 (mục 15, hồ sơ 28): vòng tầm phát hiện của quái tinh anh/boss khi bật
    if ((m.isElite || m.isBoss) && getSettingsCached().showAggroRing === true) {
      var ringR = m.aggroRange || spec.aggroRange || 150;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 90, 90, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.arc(m.x, m.y, ringR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // HERB-CODE: tải manifest linh dược (đồng bộ Node, fetch bất đồng bộ ở trình duyệt).
  var herbManifestCache = null;
  function loadHerbManifestSync() {
    if (herbManifestCache) return herbManifestCache;
    if (typeof require !== 'undefined') {
      try {
        herbManifestCache = require('../assets/art/herb/herb-manifest.json');
        return herbManifestCache;
      } catch (e) { /* fallback */ }
      try {
        herbManifestCache = require('./../assets/art/herb/herb-manifest.json');
        return herbManifestCache;
      } catch (e2) { /* fallback */ }
    }
    if (typeof window !== 'undefined' && window.__HERB_MANIFEST__) {
      herbManifestCache = window.__HERB_MANIFEST__;
      return herbManifestCache;
    }
    return null;
  }

  function getHerbSpriteInfo(key) {
    var m = loadHerbManifestSync();
    if (!m) return null;
    var info = null;
    if (m.sprites && m.sprites[key]) info = m.sprites[key];
    else if (m[key]) info = m[key];
    if (!info || !info.path) return null;
    var w = (typeof info.width === 'number') ? info.width : info.w;
    var h = (typeof info.height === 'number') ? info.height : info.h;
    var pivot = info.pivot;
    if (!pivot) pivot = { x: (typeof info.pivotX === 'number' ? info.pivotX : w / 2), y: (typeof info.pivotY === 'number' ? info.pivotY : h) };
    var scale = (typeof info.scale === 'number') ? info.scale : 1;
    var off = info.drawOffset || null;
    if (!w || !h) return null;
    return {
      key: key, path: info.path, width: w, height: h, pivot: pivot, scale: scale,
      drawOffset: { x: (off && typeof off.x === 'number') ? off.x : 0, y: (off && typeof off.y === 'number') ? off.y : 0 },
      role: info.role || null
    };
  }

  /** Ảnh + thông tin manifest của một sprite linh dược; null nếu chưa nạp được. */
  function getHerbSpriteImage(key) {
    var info = getHerbSpriteInfo(key);
    if (!info) return null;
    var img = assets[info.path];
    if (!img || !img.complete || !img.naturalWidth) return null;
    return { info: info, img: img };
  }

  /** Vẽ một sprite linh dược theo manifest. Trả về true nếu vẽ được, false nếu fallback. */
  function drawHerbSprite(key, x, y, scaleMul) {
    var res = getHerbSpriteImage(key);
    if (!res) return false;
    var info = res.info;
    var s = (info.scale || 1) * (scaleMul || 1);
    var dw = info.width * s;
    var dh = info.height * s;
    var px = info.pivot.x * s;
    var py = info.pivot.y * s;
    // drawOffset là dịch neo (pixel hiển thị) do gói hình khai báo.
    var dx = (info.drawOffset.x || 0) * (scaleMul || 1);
    var dy = (info.drawOffset.y || 0) * (scaleMul || 1);
    ctx.drawImage(res.img, x + dx - px, y + dy - py, dw, dh);
    return true;
  }

  /**
   * Y cho vòng tiến độ / viên ngọc trạng thái: nằm TRÊN ngọn sprite (suy từ
   * manifest) để không bị lá che; fallback về độ cao cũ khi chưa có sprite.
   */
  function herbMarkerY(key, baseY, fallbackOffset) {
    var info = getHerbSpriteInfo(key);
    if (!info) return baseY - fallbackOffset;
    var s = info.scale || 1;
    return baseY - info.height * s - 12;
  }

  /**
   * Bốn dải giai đoạn theo tiến độ hồi (0..1) + trạng thái sẵn sàng.
   * PROVISIONAL: 0.33–0.55 -> S1, 0.55–0.8 -> S2, 0.8–1 -> S3, sẵn sàng -> ready.
   * Trả về: 0 (chưa mọc), 1, 2, 3, hoặc 'ready'.
   */
  function herbStageForProgress(prog, isReady) {
    if (isReady) return 'ready';
    if (typeof prog !== 'number' || !isFinite(prog) || prog <= 0) return 0;
    if (prog >= 0.8) return 3;
    if (prog >= 0.55) return 2;
    if (prog >= 0.33) return 1;
    return 0;
  }

  /**
   * Đợt 6 (Việc 3 — mục 4): vẽ LUỐNG LINH ĐIỀN tại các nút hái Vườn Linh Dược (tong-mon).
   * Luống 124x88: gò đất nâu có rãnh + viền sáng hơn nền + bóng tiếp xúc.
   * Trạng thái: sẵn sàng = cụm linh thảo phát sáng + dấu ngọc nảy; đang mọc lại =
   * mầm theo tiến độ hồi (đất trơ / mầm hai lá / cây non) + vòng tiến độ.
   * HERB-CODE: phần luống + cây vẽ bằng sprite từ manifest; fallback vẽ cũ nếu sprite chưa nạp.
   */
  // REALHERB 2026-12-26: thảo dược vẽ như cây thật — thân cong, lá hai lớp
  // gradient có gân + giọt sương, nấm linh chi có mũ đốm, mỏ linh thạch tinh thể.
  function drawHerbPlant(cx, cy, scale, seed, itemId, nowSec) {
    var sway = Math.sin(nowSec * 1.3 + seed) * 2.2 * scale;
    ctx.save();
    // AO chân cây
    ctx.translate(cx, cy);
    ctx.scale(1, 0.32);
    var aoH = ctx.createRadialGradient(0, 0, 4, 0, 0, 30 * scale);
    aoH.addColorStop(0, 'rgba(6,14,8,0.42)');
    aoH.addColorStop(1, 'rgba(6,14,8,0)');
    ctx.fillStyle = aoH;
    ctx.beginPath(); ctx.arc(0, 0, 30 * scale, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    // Thích ứng deploy: chỉ hai món có ảnh thật mới dùng ảnh; linh thạch
    // vẽ tinh thể thủ tục, các món deploy thêm (thanh-tam-thao,
    // linh-chi-sau-nui...) vẽ thủ tục theo họ nấm/lá ở dưới.
    var herbImg = itemId === 'linh-chi-rung' ? assets['assets/art/herb-linh-chi-rung-real-v2.png'] : (itemId === 'la-thanh-tuy' ? assets['assets/art/herb-la-thanh-tuy-real-v2.png'] : null);
    if (herbImg && herbImg.complete && herbImg.naturalWidth > 0) {
      var herbH = (itemId === 'linh-chi-rung' ? 56 : 70) * scale;
      var herbW = herbH * herbImg.naturalWidth / herbImg.naturalHeight;
      var herbSlices = currentQuality === 'thap' ? 1 : 16;
      var herbAmp = currentQuality === 'thap' ? 0 : (Math.sin(nowSec * 1.25 + seed) * 1.7 + Math.sin(nowSec * 2.7 + seed * 1.6) * 0.55) * scale;
      for (var hs = 0; hs < herbSlices; hs++) {
        var hf = 1 - (hs + 0.5) / herbSlices;
        ctx.drawImage(herbImg, 0, hs * herbImg.naturalHeight / herbSlices, herbImg.naturalWidth, herbImg.naturalHeight / herbSlices + 1,
          cx - herbW / 2 + herbAmp * hf * hf, cy - herbH + hs * herbH / herbSlices, herbW, herbH / herbSlices + 1);
      }
      if (currentQuality !== 'thap') {
        ctx.save();
        for (var hp = 0; hp < 3; hp++) {
          var hph = (nowSec * 0.2 + hp / 3 + seed * 0.11) % 1;
          ctx.globalAlpha = (1 - hph) * 0.65; ctx.fillStyle = '#b8ffd0';
          ctx.beginPath(); ctx.arc(cx + Math.sin(seed + hp * 2.2 + hph * 5) * 15 * scale, cy - 18 * scale - hph * 48 * scale, 1.8, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }
      return;
    }
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    if (itemId === 'linh-thach') {
      var crystals = [[-14, 0, 10, 30, -0.25], [0, 0, 13, 44, 0.05], [14, 0, 9, 26, 0.3], [6, 0, 7, 18, 0.45]];
      for (var ci = 0; ci < crystals.length; ci++) {
        var cr = crystals[ci];
        ctx.save();
        ctx.translate(cr[0], cr[1]); ctx.rotate(cr[4]);
        var cg = ctx.createLinearGradient(-cr[2], 0, cr[2], 0);
        cg.addColorStop(0, '#2b7ea8'); cg.addColorStop(0.45, '#9fe8ff'); cg.addColorStop(1, '#2b6ea8');
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.moveTo(-cr[2] / 2, 0); ctx.lineTo(0, -cr[3]); ctx.lineTo(cr[2] / 2, 0); ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(220,250,255,0.8)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, -cr[3]); ctx.lineTo(0, 0); ctx.stroke();
        ctx.restore();
      }
    } else if (itemId === 'linh-chi-rung' || itemId === 'linh-chi-sau-nui') {
      var caps = [[-15, -6, 15], [2, -14, 20], [17, -4, 12]];
      for (var mi = 0; mi < caps.length; mi++) {
        var cap = caps[mi];
        ctx.strokeStyle = '#cbb59a'; ctx.lineWidth = 5; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(cap[0], 2);
        ctx.quadraticCurveTo(cap[0] + sway * 0.3, cap[1] + 8, cap[0] + sway * 0.5, cap[1] + 4);
        ctx.stroke();
        var mg = ctx.createRadialGradient(cap[0] - cap[2] * 0.3 + sway * 0.5, cap[1] - 4, 2, cap[0] + sway * 0.5, cap[1], cap[2]);
        mg.addColorStop(0, '#e8906a'); mg.addColorStop(0.55, '#a84a2e'); mg.addColorStop(1, '#6e2c1c');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.ellipse(cap[0] + sway * 0.5, cap[1] + 2, cap[2], cap[2] * 0.52, 0, Math.PI, 0);
        ctx.quadraticCurveTo(cap[0] + sway * 0.5, cap[1] + 7, cap[0] - cap[2] + sway * 0.5, cap[1] + 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,235,210,0.75)';
        for (var sp2 = 0; sp2 < 4; sp2++) {
          var sx2 = cap[0] + sway * 0.5 + Math.sin(seed + mi * 7 + sp2 * 2.4) * cap[2] * 0.55;
          var sy2 = cap[1] - 2 - Math.abs(Math.cos(seed + sp2 * 1.9)) * cap[2] * 0.28;
          ctx.beginPath(); ctx.ellipse(sx2, sy2, 2.4, 1.4, 0.4, 0, Math.PI * 2); ctx.fill();
        }
      }
    } else {
      // Cây lá: 7 thân cong hai lớp lá (lớp sau tối, lớp trước sáng có gân+sương)
      for (var layer = 0; layer < 2; layer++) {
        for (var li = -3; li <= 3; li++) {
          var lean = li * 6.5 + (layer ? 3 : -2);
          var hgt = (layer ? 30 : 38) - Math.abs(li) * 3.4;
          var tipX = lean * 1.5 + sway * (0.6 + layer * 0.5);
          var tipY = -hgt;
          ctx.strokeStyle = layer ? '#3d9e57' : '#256b3a';
          ctx.lineWidth = layer ? 2.2 : 2.8; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(li * 2.4, 2);
          ctx.quadraticCurveTo(lean * 0.7 + sway * 0.3, -hgt * 0.55, tipX, tipY);
          ctx.stroke();
          for (var lf = 0; lf < 3; lf++) {
            var fr = 0.45 + lf * 0.27;
            var lx = li * 2.4 + (tipX - li * 2.4) * fr;
            var ly = 2 + (tipY - 2) * fr;
            var side = (lf % 2 === 0 ? 1 : -1) * (li < 0 ? -1 : 1);
            var leafLen = (layer ? 11 : 13) * (1 - lf * 0.18);
            ctx.save();
            ctx.translate(lx, ly);
            ctx.rotate(side * 0.75 + sway * 0.012);
            var lg = ctx.createLinearGradient(0, 0, side * leafLen, 0);
            if (layer) { lg.addColorStop(0, '#2f8f4c'); lg.addColorStop(1, '#7ce898'); }
            else { lg.addColorStop(0, '#1f6b38'); lg.addColorStop(1, '#4cb56a'); }
            ctx.fillStyle = lg;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(side * leafLen * 0.55, -leafLen * 0.34, side * leafLen, 0);
            ctx.quadraticCurveTo(side * leafLen * 0.55, leafLen * 0.30, 0, 0);
            ctx.fill();
            ctx.strokeStyle = 'rgba(220,255,225,0.55)'; ctx.lineWidth = 0.8;
            ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(side * leafLen * 0.92, 0); ctx.stroke();
            if (layer && lf === 2) {
              ctx.fillStyle = 'rgba(210,245,255,0.9)';
              ctx.beginPath(); ctx.arc(side * leafLen * 0.6, -2, 1.7, 0, Math.PI * 2); ctx.fill();
            }
            ctx.restore();
          }
        }
      }
      // nụ linh khí giữa bụi
      var budPulse = 0.75 + 0.25 * Math.sin(nowSec * 2.6 + seed);
      ctx.fillStyle = 'rgba(190,255,205,' + (0.85 * budPulse).toFixed(3) + ')';
      ctx.beginPath(); ctx.arc(sway, -34, 3.4 * budPulse, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    // tia linh khí bay lên
    if (currentQuality !== 'thap') {
      ctx.save();
      for (var pi = 0; pi < 3; pi++) {
        var ph = (nowSec * 0.22 + pi / 3 + seed * 0.13) % 1;
        ctx.globalAlpha = (1 - ph) * 0.75;
        ctx.fillStyle = itemId === 'linh-thach' ? '#9fe8ff' : '#a8ffc0';
        ctx.beginPath();
        ctx.arc(cx + Math.sin(seed + pi * 2.1 + ph * 5) * 13 * scale, cy - 12 * scale - ph * 42 * scale, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawHerbCluster(cx, cy, scale, glow) {
    // GARDENREAL: hai hàng linh dược thật, cây sau nhỏ/cao hơn cây trước.
    var nowS = performance.now() / 1000;
    var cols = [-36, 0, 36];
    for (var r = 0; r < 2; r++) for (var c = 0; c < 3; c++) {
      drawHerbPlant(cx + (cols[c] + (r ? 7 : -5)) * scale, cy + (r ? 22 : 2) * scale,
        scale * (r ? 0.58 : 0.46), cx * 0.01 + r * 2.7 + c * 1.9, 'la-thanh-tuy', nowS);
    }
  }

  function drawGardenPlotClassic(node, isReady, nowSec, idx) {
    var cx = node.x;
    var cy = node.y;
    var x0 = cx - 62;
    var y0 = cy - 44;
    var flourish = getSettingsCached().flourishEffects !== false;

    ctx.save();
    // Bóng tiếp xúc
    ctx.fillStyle = 'rgba(8, 10, 6, 0.30)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 42, 68, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    // Gò đất + rãnh (REALHERB/GARDENREAL 2026-12-26: đất gradient, rãnh
    // cong có vệt sáng, viền đá quanh luống — chỉ đường vẽ dự phòng này;
    // luống sprite HERB-GRID của deploy giữ nguyên)
    ctx.beginPath();
    ctx.roundRect(x0, y0, 124, 88, 9);
    var soilG = ctx.createLinearGradient(x0, y0, x0, y0 + 88); soilG.addColorStop(0, '#6d4c2e'); soilG.addColorStop(0.55, '#4c331d'); soilG.addColorStop(1, '#2e1e10'); ctx.fillStyle = soilG;
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(x0 + 6, y0 + 6, 112, 76, 7);
    ctx.fillStyle = 'rgba(126,88,50,0.55)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(43, 28, 15, 0.6)';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    for (var f = -1; f <= 1; f++) {
      ctx.beginPath(); ctx.moveTo(cx + f * 32, y0 + 12); ctx.quadraticCurveTo(cx + f * 32 + 3, cy, cx + f * 32, y0 + 76); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,226,170,0.20)'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(cx + f * 32 + 4, y0 + 14); ctx.quadraticCurveTo(cx + f * 32 + 7, cy, cx + f * 32 + 4, y0 + 74); ctx.stroke();
      ctx.strokeStyle = 'rgba(43,28,15,0.6)'; ctx.lineWidth = 5;
    }
    // viền đá quanh luống
    for (var stn = 0; stn < 18; stn++) {
      var sx3 = x0 + 5 + stn * 6.7, sy3 = stn % 2 ? y0 + 3 : y0 + 85;
      ctx.fillStyle = stn % 3 ? '#8d8a7c' : '#a8a28f';
      ctx.beginPath(); ctx.ellipse(sx3, sy3, 4.6, 3.1, stn * 0.4, 0, Math.PI * 2); ctx.fill();
    }
    // Đốm đất tạo hạt (vị trí tất định theo chỉ số nút, không nhấp nháy giữa các khung)
    ctx.fillStyle = 'rgba(255, 230, 180, 0.10)';
    for (var sp = 0; sp < 14; sp++) {
      var spx = x0 + 12 + ((Math.sin(idx * 37.7 + sp * 91.3) * 0.5 + 0.5) * 100);
      var spy = y0 + 10 + ((Math.cos(idx * 21.9 + sp * 57.1) * 0.5 + 0.5) * 68);
      ctx.beginPath();
      ctx.arc(spx, spy, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    // Viền luống sáng hơn nền
    ctx.beginPath();
    ctx.roundRect(x0, y0, 124, 88, 9);
    ctx.strokeStyle = '#9c8a66';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(x0 + 3, y0 + 3, 118, 82, 7);
    ctx.strokeStyle = 'rgba(255, 233, 168, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    if (isReady) {
      drawHerbCluster(cx, cy + 6, 1, true);
      // Dấu hiệu trạng thái: viên ngọc nảy trên luống
      var bobM = flourish ? Math.sin(nowSec * 3 + idx) * 3.5 : 0;
      ctx.save();
      ctx.translate(cx, cy - 56 + bobM);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = '#7dffb0';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4;
      ctx.shadowColor = 'rgba(125, 255, 176, 0.9)';
      ctx.shadowBlur = qualityShadow(8);
      ctx.fillRect(-6, -6, 12, 12);
      ctx.strokeRect(-6, -6, 12, 12);
      ctx.restore();
    } else {
      var readyAt = harvestReadyTimes[node.id] || 0;
      var respawn = node.respawnSec || 90;
      var prog = 1 - Math.max(0, (readyAt - nowSec)) / respawn;
      if (prog < 0) prog = 0;
      if (prog > 1) prog = 1;
      if (prog >= 0.66) drawHerbCluster(cx, cy + 6, 0.8, false);
      else if (prog >= 0.33) drawHerbCluster(cx, cy + 6, 0.45, false);
      // Vòng tiến độ hồi
      ctx.save();
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.30)';
      ctx.beginPath();
      ctx.arc(cx, cy - 56, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#ffd94d';
      ctx.beginPath();
      ctx.arc(cx, cy - 56, 9, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Đợt LINHME-MAP: Vẽ nền thủ tục Ruộng Linh Mễ (Ghi nợ đợt hình ảnh)
  // LINHME-BEAUTY 2026-12-26: nền ruộng Linh Mễ vẽ như tranh — thung lũng
  // sáng, ruộng bậc thang nước trong, lúa linh khí vàng-xanh, mương linh
  // tuyền lấp lánh, trúc/thông viền, chòi canh, ao sen, sương sớm.
  function drawRuongLinhMeProceduralBg(ctx, w, h, nowSec) {
    ctx.save();
    var t = nowSec || 0;
    var seed = 987654;
    function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }

    // 1. Thung lũng xanh sáng + loang tông + vân cỏ
    var bgGrad = ctx.createLinearGradient(0, 0, w, h);
    bgGrad.addColorStop(0, '#7fae6d'); bgGrad.addColorStop(0.45, '#67975c'); bgGrad.addColorStop(1, '#4f7f52');
    ctx.fillStyle = bgGrad; ctx.fillRect(0, 0, w, h);
    for (var p = 0; p < 46; p++) {
      ctx.fillStyle = rnd() < 0.5 ? 'rgba(255,250,200,0.06)' : 'rgba(30,70,35,0.08)';
      ctx.beginPath(); ctx.ellipse(rnd() * w, rnd() * h, 60 + rnd() * 170, 26 + rnd() * 70, rnd() * 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.lineWidth = 1.4;
    for (var gi = 0; gi < 700; gi++) {
      var gx = rnd() * w, gy = rnd() * h;
      ctx.strokeStyle = rnd() < 0.12 ? 'rgba(245,220,150,0.5)' : 'rgba(35,85,40,0.45)';
      ctx.beginPath(); ctx.moveTo(gx, gy);
      ctx.quadraticCurveTo(gx + Math.sin(t * 1.3 + gi) * 3, gy - 6, gx + Math.sin(t + gi) * 5, gy - 12); ctx.stroke();
      if (gi % 23 === 0) { ctx.fillStyle = gi % 46 ? '#f6c9d8' : '#fff0a8'; ctx.beginPath(); ctx.arc(gx, gy - 4, 2.3, 0, Math.PI * 2); ctx.fill(); }
    }

    // 2. Năm phân khu ruộng bậc thang (đúng tọa độ ô trồng cũ)
    var zones = [
      { name: 'Thượng Điền', x: 250, y: 120, w: 200, h: 210 },
      { name: 'Trung Điền',  x: 520, y: 140, w: 280, h: 160 },
      { name: 'Đông Điền',   x: 840, y: 120, w: 210, h: 210 },
      { name: 'Hạ Điền 1',   x: 300, y: 440, w: 280, h: 160 },
      { name: 'Hạ Điền 2',   x: 700, y: 410, w: 120, h: 230 }
    ];
    zones.forEach(function (zn, zi) {
      // Bờ ruộng đất + bóng đổ mềm
      ctx.fillStyle = 'rgba(20,40,20,0.28)';
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(zn.x - 12, zn.y - 6, zn.w + 24, zn.h + 24, 14) : ctx.rect(zn.x - 12, zn.y - 6, zn.w + 24, zn.h + 24); ctx.fill();
      ctx.fillStyle = '#6d5433';
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(zn.x - 12, zn.y - 12, zn.w + 24, zn.h + 24, 14) : ctx.rect(zn.x - 12, zn.y - 12, zn.w + 24, zn.h + 24); ctx.fill();
      ctx.fillStyle = '#86683f';
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(zn.x - 8, zn.y - 8, zn.w + 16, zn.h + 16, 11) : ctx.rect(zn.x - 8, zn.y - 8, zn.w + 16, zn.h + 16); ctx.fill();
      // Mặt ruộng nước trong phản chiếu trời
      var wg = ctx.createLinearGradient(zn.x, zn.y, zn.x + zn.w, zn.y + zn.h);
      wg.addColorStop(0, '#8fc7a8'); wg.addColorStop(0.5, '#6fae86'); wg.addColorStop(1, '#57936f');
      ctx.fillStyle = wg; ctx.fillRect(zn.x, zn.y, zn.w, zn.h);
      // Hàng lúa linh mễ: chấm mầm xanh-vàng theo hàng, đung đưa nhẹ
      for (var ry = zn.y + 14; ry < zn.y + zn.h - 6; ry += 16) {
        for (var rx = zn.x + 12; rx < zn.x + zn.w - 6; rx += 15) {
          var sway = Math.sin(t * 1.6 + rx * 0.05 + ry * 0.03) * 1.6;
          ctx.strokeStyle = 'rgba(46,110,52,0.75)'; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(rx, ry); ctx.quadraticCurveTo(rx + sway, ry - 6, rx + sway * 1.6, ry - 11); ctx.stroke();
          ctx.fillStyle = ((rx + ry + zi * 37) % 5 === 0) ? 'rgba(250,220,130,0.9)' : 'rgba(140,220,130,0.85)';
          ctx.beginPath(); ctx.ellipse(rx + sway * 1.6, ry - 12, 2.6, 1.7, 0.5, 0, Math.PI * 2); ctx.fill();
        }
      }
      // Vệt sáng mặt nước trôi
      ctx.strokeStyle = 'rgba(255,255,240,0.20)'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      for (var s2 = 0; s2 < 3; s2++) {
        var sy = zn.y + 26 + s2 * (zn.h / 3) + Math.sin(t * 0.9 + zi + s2 * 2) * 4;
        ctx.beginPath(); ctx.moveTo(zn.x + 16, sy); ctx.quadraticCurveTo(zn.x + zn.w / 2, sy - 7, zn.x + zn.w - 16, sy); ctx.stroke();
      }
      // Đá bờ ruộng
      ctx.fillStyle = 'rgba(150,145,130,0.9)';
      for (var bx = zn.x - 8; bx <= zn.x + zn.w + 8; bx += 22) {
        ctx.beginPath(); ctx.ellipse(bx, zn.y - 9, 6, 3.6, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(bx + 9, zn.y + zn.h + 9, 6, 3.6, 0, 0, Math.PI * 2); ctx.fill();
      }
      // Bảng tên gỗ mạ vàng
      ctx.fillStyle = 'rgba(62,42,22,0.88)';
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(zn.x + 2, zn.y - 34, 86, 20, 5) : ctx.rect(zn.x + 2, zn.y - 34, 86, 20); ctx.fill();
      ctx.strokeStyle = 'rgba(212,175,55,0.8)'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.fillStyle = '#f5e4b8'; ctx.font = 'bold 12px sans-serif'; ctx.fillText(zn.name, zn.x + 10, zn.y - 20);
    });

    // 3. Mương linh tuyền nối các khu, nước chảy lấp lánh
    function channel(pts) {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = '#5d7d68'; ctx.lineWidth = 15;
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
      ctx.strokeStyle = '#7fc4c9'; ctx.lineWidth = 9; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 2;
      ctx.setLineDash([14, 22]); ctx.lineDashOffset = -t * 36; ctx.stroke(); ctx.setLineDash([]);
    }
    channel([[180, 84], [1050, 84]]);
    channel([[490, 84], [482, 260], [492, 400], [486, 560], [492, 716]]);
    channel([[180, 716], [1080, 716]]);
    channel([[1052, 84], [1058, 330], [1050, 560], [1076, 716]]);

    // 4. Lối đá từ cổng Tây, từng viên đá cuội
    ctx.fillStyle = 'rgba(196,178,140,0.55)';
    ctx.beginPath(); ctx.ellipse(560, 392, 520, 30, 0, 0, Math.PI * 2); ctx.fill();
    for (var st = 0; st < 90; st++) {
      var sx = 60 + rnd() * 1010, sy2 = 372 + rnd() * 42;
      ctx.fillStyle = rnd() < 0.5 ? 'rgba(168,158,138,0.95)' : 'rgba(196,186,160,0.95)';
      ctx.beginPath(); ctx.ellipse(sx, sy2, 7 + rnd() * 8, 4 + rnd() * 4, rnd(), 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(90,80,60,0.35)'; ctx.lineWidth = 1; ctx.stroke();
    }

    // 5. Ao sen đông nam + chòi canh + trúc/thông viền
    var pondG = ctx.createRadialGradient(985, 565, 12, 985, 565, 105);
    pondG.addColorStop(0, '#9fd4d8'); pondG.addColorStop(1, '#5d9db0');
    ctx.fillStyle = pondG;
    ctx.beginPath(); ctx.ellipse(985, 565, 108, 72, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(150,145,130,0.95)'; ctx.lineWidth = 7; ctx.stroke();
    for (var lp = 0; lp < 16; lp++) {
      var la = rnd() * Math.PI * 2, lr = rnd() * 78;
      ctx.fillStyle = 'rgba(70,140,80,0.9)';
      ctx.beginPath(); ctx.ellipse(985 + Math.cos(la) * lr, 565 + Math.sin(la) * lr * 0.62, 11, 6, la, 0, Math.PI * 2); ctx.fill();
      if (lp % 5 === 0) { ctx.fillStyle = '#f2a9c4'; ctx.beginPath(); ctx.arc(985 + Math.cos(la) * lr, 560 + Math.sin(la) * lr * 0.62, 4, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 2;
    for (var rp = 0; rp < 3; rp++) {
      ctx.beginPath(); ctx.ellipse(985, 565, 26 + rp * 26 + Math.sin(t * 1.8 + rp) * 3, 14 + rp * 15, 0, Math.PI * 1.1, Math.PI * 1.8); ctx.stroke();
    }
    // Chòi canh mái tranh đông nam
    ctx.fillStyle = 'rgba(20,40,20,0.3)'; ctx.beginPath(); ctx.ellipse(930, 712, 62, 14, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#8a6a44'; ctx.fillRect(892, 664, 76, 42);
    ctx.fillStyle = '#5d4630'; ctx.fillRect(920, 678, 22, 28);
    ctx.fillStyle = '#a8843f';
    ctx.beginPath(); ctx.moveTo(878, 668); ctx.lineTo(930, 628); ctx.lineTo(982, 668); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(90,64,28,0.6)'; ctx.lineWidth = 1.4;
    for (var th = 0; th < 7; th++) { ctx.beginPath(); ctx.moveTo(892 + th * 13, 664); ctx.lineTo(918 + th * 4, 634); ctx.stroke(); }
    // Trúc viền bắc/đông + thông góc
    function bamboo(bx, by, n) {
      for (var i = 0; i < n; i++) {
        var x = bx + (rnd() - 0.5) * 46, hh = 62 + rnd() * 46, sw = Math.sin(t * 1.2 + x) * 4;
        ctx.strokeStyle = 'rgba(52,110,62,0.9)'; ctx.lineWidth = 4; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x, by); ctx.quadraticCurveTo(x + sw * 0.4, by - hh * 0.6, x + sw, by - hh); ctx.stroke();
        ctx.strokeStyle = 'rgba(84,150,84,0.85)'; ctx.lineWidth = 2;
        for (var lf = 0; lf < 5; lf++) {
          var ly = by - hh * (0.55 + lf * 0.1);
          ctx.beginPath(); ctx.moveTo(x + sw * 0.7, ly); ctx.quadraticCurveTo(x + 16, ly - 6, x + 26, ly + 2); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(x + sw * 0.7, ly); ctx.quadraticCurveTo(x - 16, ly - 6, x - 26, ly + 2); ctx.stroke();
        }
      }
    }
    bamboo(120, 96, 7); bamboo(1128, 110, 8); bamboo(1136, 430, 7); bamboo(130, 742, 7); bamboo(620, 92, 6);
    // Sương sớm trôi
    for (var mi = 0; mi < 5; mi++) {
      var mx = ((mi * 330 + t * 14) % (w + 320)) - 160, my = 90 + mi * 150;
      var mg = ctx.createRadialGradient(mx, my, 8, mx, my, 170);
      mg.addColorStop(0, 'rgba(255,255,250,0.16)'); mg.addColorStop(1, 'rgba(255,255,250,0)');
      ctx.fillStyle = mg; ctx.beginPath(); ctx.ellipse(mx, my, 180, 42, 0, 0, Math.PI * 2); ctx.fill();
    }

    // 6. Cổng gỗ Tây + bia nông vụ
    ctx.fillStyle = '#5d4630'; ctx.fillRect(24, 356, 12, 128); ctx.fillRect(64, 356, 12, 128);
    ctx.fillStyle = '#7a5c38'; ctx.fillRect(8, 344, 84, 14);
    ctx.fillStyle = '#46564f';
    ctx.beginPath(); ctx.moveTo(2, 346); ctx.lineTo(50, 322); ctx.lineTo(98, 346); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(62,42,22,0.9)'; ctx.fillRect(26, 362, 48, 18);
    ctx.fillStyle = '#f5e4b8'; ctx.font = 'bold 11px sans-serif'; ctx.fillText('Sơn Môn', 31, 375);
    ctx.fillStyle = '#7d7668';
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(168, 330, 50, 40, 6) : ctx.rect(168, 330, 50, 40); ctx.fill();
    ctx.strokeStyle = '#c5a059'; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = '#fff3cf'; ctx.font = 'bold 11px sans-serif'; ctx.fillText('Bia Nông', 174, 348);
    ctx.font = 'bold 10px sans-serif'; ctx.fillText('Vụ', 190, 362);
    ctx.restore();
  }


  // Đợt LINHME-MAP: Vẽ 32 ô trồng trên map riêng Ruộng Linh Mễ (ruong-linh-me)
  function drawTongMonFarmPlots(nowSec) {
    if (currentMapId !== 'ruong-linh-me' || !player) return;
    var farmApi = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
    if (!farmApi || !farmApi.getPlotsConfig) return;
    var configs = farmApi.getPlotsConfig();
    var flourish = getSettingsCached().flourishEffects !== false;
    var nowMs = Date.now();

    for (var i = 0; i < configs.length; i++) {
      var cfg = configs[i];
      var view = farmApi.getPlotView(player, i, nowMs);
      var cx = cfg.x;
      var cy = cfg.y;

      ctx.save();
      if (view.state === 'empty') {
        // Ô trống: gò đất nhỏ hình ellipse, mép sới tơi xốp
        ctx.fillStyle = 'rgba(28, 20, 14, 0.40)';
        ctx.beginPath();
        ctx.ellipse(cx, cy + 2, 12, 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(168, 137, 58, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(cx, cy + 2, 10, 5, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (view.state === 'growing') {
        // Đang mọc: gò đất + cây non
        ctx.fillStyle = 'rgba(28, 20, 14, 0.50)';
        ctx.beginPath();
        ctx.ellipse(cx, cy + 2, 13, 7, 0, 0, Math.PI * 2);
        ctx.fill();

        // Mầm hoặc nhánh cây
        var stage = view.stage || 0;
        var pScale = (stage === 0) ? 0.6 : 0.85;
        ctx.strokeStyle = '#58b858';
        ctx.lineWidth = 2 * pScale;
        ctx.beginPath();
        ctx.moveTo(cx, cy + 2);
        ctx.quadraticCurveTo(cx - 3 * pScale, cy - 8 * pScale, cx - 5 * pScale, cy - 14 * pScale);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx, cy + 2);
        ctx.quadraticCurveTo(cx + 3 * pScale, cy - 9 * pScale, cx + 5 * pScale, cy - 16 * pScale);
        ctx.stroke();

        ctx.fillStyle = '#6ade6a';
        ctx.beginPath();
        ctx.ellipse(cx - 5 * pScale, cy - 14 * pScale, 3 * pScale, 2 * pScale, -0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(cx + 5 * pScale, cy - 16 * pScale, 3.5 * pScale, 2 * pScale, 0.4, 0, Math.PI * 2);
        ctx.fill();

        if (view.watered) {
          ctx.fillStyle = 'rgba(100, 200, 255, 0.6)';
          ctx.beginPath();
          ctx.arc(cx, cy + 3, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (view.state === 'ready') {
        // Chín vàng: bông lúa tiên óng ánh + hào quang
        var bob = flourish ? Math.sin(nowSec * 3.5 + i * 0.7) * 3 : 0;
        var grad = ctx.createRadialGradient(cx, cy - 10 + bob, 2, cx, cy - 10 + bob, 16);
        grad.addColorStop(0, 'rgba(255, 220, 80, 0.55)');
        grad.addColorStop(1, 'rgba(255, 220, 80, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy - 10 + bob, 16, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#d4af37';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(cx, cy + 2);
        ctx.quadraticCurveTo(cx - 4, cy - 12 + bob, cx + 6, cy - 20 + bob);
        ctx.stroke();

        ctx.fillStyle = '#ffe066';
        for (var h = 0; h < 5; h++) {
          var hx = cx - 2 + h * 2;
          var hy = cy - 8 - h * 2.5 + bob;
          ctx.beginPath();
          ctx.ellipse(hx, hy, 3.2, 1.8, 0.5, 0, Math.PI * 2);
          ctx.fill();
        }

        if (flourish) {
          var sparkAlpha = (Math.sin(nowSec * 5 + i) * 0.5 + 0.5);
          ctx.fillStyle = 'rgba(255, 255, 220, ' + sparkAlpha + ')';
          ctx.beginPath();
          ctx.arc(cx + 7, cy - 22 + bob, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  // PLOTFIELD: cache hình lười cho ruộng Linh Điền (nạp khi vẽ lần đầu, vẽ
  // chỉ khi ảnh đã nạp xong — cổng naturalWidth như cổng minimap).
  var linhDienFieldImgCache = {};
  function getLinhDienFieldImg(src) {
    if (!src || typeof Image === 'undefined') return null;
    var img = linhDienFieldImgCache[src];
    if (!img) {
      img = new Image();
      img.src = src;
      linhDienFieldImgCache[src] = img;
    }
    return (img.complete && img.naturalWidth > 0) ? img : null;
  }

  // PLOTFIELD: vẽ 12 ô Linh Điền trên map Miếu Hoang. Dùng lại 100% hình
  // HERB-REDRAW đã duyệt (nền luống bed-soil.png + khung cây động 8fps, cùng
  // ngôn ngữ thẻ GĐ2 trong cửa sổ). Bia đá vẽ bằng mã theo mẫu "Bia Nông".
  function drawLinhDienFieldPlots(nowSec) {
    if (currentMapId !== 'mieu_hoang' || !player) return;
    var ldApi = (typeof window !== 'undefined') ? window.GameLinhDien : null;
    if (!ldApi || !ldApi.getFieldPlotsConfig) return;
    var configs = ldApi.getFieldPlotsConfig();
    var flourish = getSettingsCached().flourishEffects !== false;
    var nowMs = Date.now();
    var frame = Math.floor((nowSec || 0) * 8) % 8;
    var bedImg = getLinhDienFieldImg('assets/art/herb-redraw/bed-soil.png');

    var frameImg = getLinhDienFieldImg('assets/art/fieldstone-frame.png');
    // FIELDSTONE (Bui 17:29 2026-11-13): khung đá bao quanh ruộng, hình
    // sinh trực tiếp bám nền map (xem fieldstone-frame.manifest.json).
    // Vẽ TRƯỚC luống + bia: khung nằm ở lớp đất, không che cây/nhân vật,
    // không chặn bấm ô (vẽ canvas thuần, va chạm giữ nguyên). Hình CHƯA
    // NGHIỆM THU. Lỗ khung (1205,909,380×222) ôm ngoài 12 luống.
    if (frameImg) {
      ctx.drawImage(frameImg, 1154, 864, 482, 313);
    }

    // Bia đá "Linh Điền" giữa phía trên khung đá (vẽ bằng mã, không tệp hình mới).
    var sign = ldApi.FIELD_SIGN || { x: 1210, y: 890 };
    ctx.save();
    ctx.fillStyle = '#655848';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(sign.x, sign.y, 52, 32, 4); else ctx.rect(sign.x, sign.y, 52, 32);
    ctx.fill();
    ctx.strokeStyle = '#c5a059';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#f5e4b8';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText('Linh Điền', sign.x + 2, sign.y + 20);
    ctx.restore();

    for (var i = 0; i < configs.length; i++) {
      var cfg = configs[i];
      var cx = cfg.x;
      var cy = cfg.y;
      var unlocked = ldApi.isPlotUnlocked ? ldApi.isPlotUnlocked(player, i) : true;
      var view = ldApi.plotView(player, i, nowMs);

      ctx.save();
      // Nền luống (120×83 → ~76×52, tâm hơi dưới tâm ô).
      if (bedImg) {
        ctx.globalAlpha = unlocked ? 1 : 0.45;
        ctx.drawImage(bedImg, cx - 38, cy - 20, 76, 52);
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = unlocked ? 'rgba(28, 20, 14, 0.50)' : 'rgba(28, 20, 14, 0.25)';
        ctx.beginPath();
        ctx.ellipse(cx, cy + 6, 34, 16, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (!unlocked) { ctx.restore(); continue; }

      if (view.state === 'empty') {
        // Dấu "+" mờ nhịp nhàng gợi bấm.
        var pulse = flourish ? (0.45 + 0.35 * Math.sin(nowSec * 2.5 + i)) : 0.6;
        ctx.globalAlpha = pulse;
        ctx.fillStyle = '#f5e4b8';
        ctx.font = 'bold 20px sans-serif';
        ctx.fillText('+', cx - 7, cy + 8);
        ctx.globalAlpha = 1;
      } else if (view.state === 'growing' || view.state === 'withered') {
        var state = (ldApi.herbRedrawState) ? ldApi.herbRedrawState(view) : 'clean';
        var src = (ldApi.herbRedrawSrc) ? ldApi.herbRedrawSrc(view.itemId, view.stage, state, frame) : null;
        var img = src ? getLinhDienFieldImg(src) : null;
        if (img) {
          // Khung 140×112, chân y=108 → vẽ tỉ lệ 0.55, chân tại (cx, cy+14).
          var dw = 140 * 0.55, dh = 112 * 0.55;
          ctx.globalAlpha = (view.state === 'withered') ? 0.55 : 1;
          ctx.drawImage(img, cx - 70 * 0.55, (cy + 14) - 108 * 0.55, dw, dh);
          ctx.globalAlpha = 1;
        }
        if (view.state === 'withered') {
          ctx.fillStyle = 'rgba(200, 60, 40, 0.9)';
          ctx.font = 'bold 10px sans-serif';
          ctx.fillText('Héo', cx - 9, cy - 34);
        }
      } else if (view.state === 'ready') {
        var bob = flourish ? Math.sin(nowSec * 3.5 + i * 0.7) * 3 : 0;
        var grad = ctx.createRadialGradient(cx, cy - 14 + bob, 2, cx, cy - 14 + bob, 26);
        grad.addColorStop(0, 'rgba(255, 220, 80, 0.55)');
        grad.addColorStop(1, 'rgba(255, 220, 80, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy - 14 + bob, 26, 0, Math.PI * 2);
        ctx.fill();
        var readySrc = (ldApi.herbReadySrc) ? ldApi.herbReadySrc(view.itemId) : null;
        var readyImg = readySrc ? getLinhDienFieldImg(readySrc) : null;
        if (readyImg) {
          var rdw = 140 * 0.55, rdh = 112 * 0.55;
          ctx.drawImage(readyImg, cx - 70 * 0.55, (cy + 14 + bob) - 108 * 0.55, rdw, rdh);
        }
        ctx.fillStyle = '#ffd700';
        ctx.font = 'bold 10px sans-serif';
        ctx.fillText('Chín', cx - 9, cy - 34 + bob);
      }
      ctx.restore();
    }
  }

  function executePlotClick(plotIdx, plotCfg) {
    if (!player) return;
    var farmApi = (typeof window !== 'undefined') ? window.GameTongMonFarm : null;
    if (!farmApi) return;
    var view = farmApi.getPlotView(player, plotIdx, Date.now());

    if (view.state === 'ready') {
      var hRes = farmApi.harvest(player, plotIdx, Date.now());
      if (hRes.ok) {
        if (audioAPI && audioAPI.playChime) audioAPI.playChime();
        spawnFloatingText('+' + hRes.count + ' ' + hRes.name, plotCfg.x, plotCfg.y - 25, '#ffd700');
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast(hRes.msg);
          window.GameUI.refreshHUD();
        }
      }
      return;
    }

    if (view.state === 'empty') {
      var pRes = farmApi.plant(player, plotIdx, 'linh-me', Date.now());
      if (pRes.ok) {
        if (audioAPI && audioAPI.playClick) audioAPI.playClick();
        spawnFloatingText('Đã gieo!', plotCfg.x, plotCfg.y - 20, '#7ce898');
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast(pRes.msg);
          window.GameUI.refreshHUD();
        }
      } else {
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast(pRes.msg + ' Hãy tới gặp Dược Sư nhận việc hoặc mở Bảng Canh Tác.');
          if (window.GameUI.openTongMonFarmModal) window.GameUI.openTongMonFarmModal();
        }
      }
      return;
    }

    if (view.state === 'growing') {
      if (!view.watered) {
        var wRes = farmApi.water(player, plotIdx, Date.now());
        if (wRes.ok) {
          if (audioAPI && audioAPI.playClick) audioAPI.playClick();
          spawnFloatingText('Đã tưới nước!', plotCfg.x, plotCfg.y - 20, '#64c8ff');
          if (typeof window !== 'undefined' && window.GameUI) {
            window.GameUI.showToast(wRes.msg);
          }
          return;
        }
      }
      if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast('Ô đất ' + (plotIdx + 1) + ': ' + view.name + ' đang lớn, còn ' + view.remainSec + ' giây.');
      }
    }
  }

  // PLOTFIELD: ô Linh Điền được bấm gần nhất — đích mặc định cho Thôi Sinh
  // khi thi triển từ thanh kỹ năng tại ruộng (-1 = chưa bấm ô nào).
  var lastLinhDienPlotTouched = -1;

  // PLOTFIELD: hành động khi bấm ô Linh Điền trên map Miếu Hoang. Cùng bảng
  // trạng thái như cửa sổ cũ: trống → bảng chọn giống; đang lớn chưa tưới →
  // tưới; đang lớn đã tưới → toast thông tin; chín/héo → thu hoạch.
  function executeLinhDienPlotClick(plotIdx, plotCfg) {
    if (!player) return;
    var ldApi = (typeof window !== 'undefined') ? window.GameLinhDien : null;
    if (!ldApi) return;
    if (ldApi.isPlotUnlocked && !ldApi.isPlotUnlocked(player, plotIdx)) {
      var cond = (ldApi.getPlotUnlockCondition) ? ldApi.getPlotUnlockCondition(player, plotIdx) : 'Ô đất còn khóa.';
      if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast('Ô đất còn khóa: ' + cond);
      return;
    }
    var view = ldApi.plotView(player, plotIdx, Date.now());

    if (view.state === 'ready' || view.state === 'withered') {
      var hRes = ldApi.harvest(player, plotIdx);
      if (hRes.ok) {
        if (audioAPI && audioAPI.playChime) audioAPI.playChime();
        var plantDef = (ldApi.PLANTABLE && hRes.itemId) ? ldApi.PLANTABLE[hRes.itemId] : null;
        spawnFloatingText('+' + hRes.count + ' ' + (plantDef ? plantDef.name : ''), plotCfg.x, plotCfg.y - 25, '#ffd700');
        if (typeof window !== 'undefined' && window.GameUI) {
          window.GameUI.showToast(hRes.msg);
          window.GameUI.refreshHUD();
        }
      } else if (typeof window !== 'undefined' && window.GameUI) {
        window.GameUI.showToast(hRes.msg);
      }
      return;
    }

    if (view.state === 'empty') {
      if (ldApi.openFieldSeedPanel) ldApi.openFieldSeedPanel(plotIdx);
      return;
    }

    if (view.state === 'growing') {
      if (!view.watered) {
        var wRes = ldApi.waterPlot(player, plotIdx);
        if (wRes.ok) {
          if (audioAPI && audioAPI.playClick) audioAPI.playClick();
          spawnFloatingText('Đã tưới nước!', plotCfg.x, plotCfg.y - 20, '#64c8ff');
          if (typeof window !== 'undefined' && window.GameUI) window.GameUI.showToast(wRes.msg);
          return;
        }
      }
      if (typeof window !== 'undefined' && window.GameUI) {
        var gDef = (ldApi.PLANTABLE && view.itemId) ? ldApi.PLANTABLE[view.itemId] : null;
        var gMsg = 'Ô đất ' + (plotIdx + 1) + ': ' + (gDef ? gDef.name : '') + ' đang lớn ' + Math.floor(view.progress * 100) + '%, còn ' + view.remainSec + ' giây.';
        if (view.needSkill) gMsg += ' Đang cần dùng pháp quyết chăm sóc!';
        window.GameUI.showToast(gMsg);
      }
    }
  }

  /** Dịch neo Y (drawOffset) của một sprite trong manifest; fallback khi chưa có. */
  function herbSpriteOffsetY(key, fallback) {
    var info = getHerbSpriteInfo(key);
    if (!info) return fallback;
    return info.drawOffset.y || 0;
  }

  /** Tiến độ hồi của một điểm hái (0..1). */
  function herbProgressOf(node, nowSec) {
    var readyAt = harvestReadyTimes[node.id] || 0;
    var respawn = node.respawnSec || 90;
    var prog = 1 - Math.max(0, (readyAt - nowSec)) / respawn;
    if (prog < 0) prog = 0;
    if (prog > 1) prog = 1;
    return prog;
  }

  /** Giai đoạn -> khóa sprite trong manifest. */
  function herbSpriteKey(prefix, stage) {
    if (stage === 'ready') return prefix + '-ready';
    if (stage === 3) return prefix + '-s3';
    if (stage === 2) return prefix + '-s2';
    if (stage === 1) return prefix + '-s1';
    return null;
  }

  /**
   * HERB-GRID: lưới chia cây đều của một điểm hái (mục grids trong manifest,
   * khóa theo id điểm). Trả về mảng [x, y] pivot tuyệt đối từng cây, hoặc null
   * khi điểm không có lưới / manifest chưa nạp — mã rơi về nhánh cụm cây.
   */
  function herbGridFor(nodeId) {
    var m = loadHerbManifestSync();
    if (!m || !m.grids) return null;
    var g = m.grids[nodeId];
    if (!g || !Array.isArray(g.plants) || g.plants.length === 0) return null;
    return g.plants;
  }

  /** Bóng tiếp xúc dưới cụm linh thảo. */
  function drawHerbGroundShadow(cx, cy, rx, ry) {
    ctx.save();
    ctx.fillStyle = 'rgba(8, 10, 6, 0.28)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Dấu hiệu "sẵn sàng": viên ngọc nảy (giữ nguyên như bản vẽ cũ). */
  function drawHerbReadyGem(cx, gemY, nowSec, idx) {
    var flourish = getSettingsCached().flourishEffects !== false;
    var bobM = flourish ? Math.sin(nowSec * 3 + idx) * 3.5 : 0;
    ctx.save();
    ctx.translate(cx, gemY + bobM);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#7dffb0';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.shadowColor = 'rgba(125, 255, 176, 0.9)';
    ctx.shadowBlur = qualityShadow(8);
    ctx.fillRect(-6, -6, 12, 12);
    ctx.strokeRect(-6, -6, 12, 12);
    ctx.restore();
  }

  /** Vòng tiến độ hồi (giữ nguyên như bản vẽ cũ, chỉ dời độ cao). */
  function drawHerbProgressRing(cx, ringY, prog, lineWidth) {
    ctx.save();
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.30)';
    ctx.beginPath();
    ctx.arc(cx, ringY, 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#ffd94d';
    ctx.beginPath();
    ctx.arc(cx, ringY, 9, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /** Điểm giữa cụm (cho quầng linh quang) suy từ manifest; fallback vị trí cũ. */
  function herbHaloPoint(node, isReady, nowSec, prefix, fallbackBaseY) {
    var stage = isReady ? 'ready' : herbStageForProgress(herbProgressOf(node, nowSec), false);
    var key = herbSpriteKey(prefix, stage);
    var info = key ? getHerbSpriteInfo(key) : null;
    if (!info) return { x: node.x, y: node.y - 12 };
    var baseY = node.y + (info.drawOffset.y || 0);
    return { x: node.x, y: baseY - info.height * (info.scale || 1) * 0.5 };
  }

  /**
   * HERB-CODE: vẽ cụm linh thảo TRỒNG của tông môn thẳng lên luống đã vẽ sẵn
   * trong tranh nền — KHÔNG vẽ lớp sprite luống (luống chồng luống nhìn xấu).
   * Sprite `herb-plot-tongmon` vẫn nằm trong gói hình làm dự phòng, mã không dùng.
   * Neo: pivot + drawOffset khai trong manifest. Fallback: vẽ cũ nếu sprite chưa nạp.
   */
  function drawGardenPlot(node, isReady, nowSec, idx) {
    var cx = node.x;
    var cy = node.y;
    var prog = isReady ? 1 : herbProgressOf(node, nowSec);
    var stage = herbStageForProgress(prog, isReady);

    // HERB-GRID (phán của Bui "chia cây đều vào luống"): điểm có lưới thì vẽ
    // cây đơn tại từng pivot trong lưới, cùng giai đoạn cho cả luống; ngọc /
    // vòng vẽ một lần phía trên hàng cây trên cùng. Bóng tiếp xúc đã nướng
    // sẵn trong sprite cây đơn nên không vẽ thêm bóng.
    var grid = herbGridFor(node.id);
    var singleKey = herbSpriteKey('herb-single', stage);
    if (grid && (stage === 0 || (singleKey && getHerbSpriteImage(singleKey)))) {
      var topY = grid[0][1];
      var gi;
      for (gi = 0; gi < grid.length; gi++) {
        if (grid[gi][1] < topY) topY = grid[gi][1];
      }
      if (singleKey) {
        for (gi = 0; gi < grid.length; gi++) {
          drawHerbSprite(singleKey, grid[gi][0], grid[gi][1], 1);
        }
      }
      var markerY = herbMarkerY(singleKey || 'herb-single-s3', topY, 68);
      if (isReady) {
        drawHerbReadyGem(cx, markerY, nowSec, idx);
      } else {
        drawHerbProgressRing(cx, markerY, prog, 2.6);
      }
      return;
    }

    var key = herbSpriteKey('herb-garden', stage);

    // Chưa nạp sprite (hoặc giai đoạn 0 chưa có cây) -> vẽ cũ, không crash.
    if (!key || !getHerbSpriteImage(key)) {
      drawGardenPlotClassic(node, isReady, nowSec, idx);
      return;
    }

    var baseY = cy + herbSpriteOffsetY(key, 8);
    drawHerbGroundShadow(cx, baseY, 30, 8);
    drawHerbSprite(key, cx, cy, 1);

    if (isReady) {
      drawHerbReadyGem(cx, herbMarkerY(key, baseY, 68), nowSec, idx);
    } else {
      drawHerbProgressRing(cx, herbMarkerY('herb-garden-s3', baseY, 68), prog, 2.6);
    }
  }

  /**
   * HERB-CODE: vẽ điểm hái dại Miếu Hoang — sprite cụm dại đặt TRÊN MẶT ĐẤT
   * tại toạ độ điểm (không luống, không icon bay), cùng 4 dải giai đoạn.
   */
  function drawWildHerb(node, isReady, nowSec, idx) {
    var cx = node.x;
    var cy = node.y;
    var prog = isReady ? 1 : herbProgressOf(node, nowSec);
    var stage = herbStageForProgress(prog, isReady);
    var key = herbSpriteKey('herb-wild', stage);

    if (!key || !getHerbSpriteImage(key)) {
      if (isReady) drawHerbCluster(cx, cy, 1, true);
      else drawHerbCluster(cx, cy, stage === 3 ? 0.8 : 0.45, false);
      return;
    }

    var baseY = cy + herbSpriteOffsetY(key, 0);
    drawHerbGroundShadow(cx, baseY, 26, 7);
    drawHerbSprite(key, cx, cy, 1);

    if (isReady) {
      drawHerbReadyGem(cx, herbMarkerY(key, baseY, 68), nowSec, idx);
    } else {
      drawHerbProgressRing(cx, herbMarkerY('herb-wild-s3', baseY, 68), prog, 2.4);
    }
  }

  // Đợt CHOPWOOD: cây chặt củi vẽ bằng ảnh thông thật (standee-pine — cùng
  // ảnh cây cảnh Miếu Hoang, đã nạp sẵn theo standee của map), KHÔNG vẽ
  // chung cụm thảo dược nữa. Gốc cây = đúng tọa độ điểm chặt (khớp bán
  // kính bấm 48px). Khi trúng: rung ngang + nghiêng nhẹ rồi tắt dần.
  // Hồi chiêu: cây mờ đi + vòng tiến độ mọc lại trên ngọn.
  function drawChopTree(node, isReady, nowSec, idx) {
    var img = assets['assets/art/standee-pine.png'];
    if (!img || !img.complete || !img.naturalWidth) {
      drawWildHerb(node, isReady, nowSec, idx); // ảnh chưa về: lùi về cụm dại cũ
      return;
    }
    var w = 104, h = Math.round(w * img.naturalHeight / img.naturalWidth);
    var nowMs = performance.now();
    var shakeLeft = (chopShakeUntil[node.id] || 0) - nowMs;
    drawHerbGroundShadow(node.x, node.y + 2, 30, 8);
    ctx.save();
    if (!isReady) ctx.globalAlpha = 0.55;
    if (shakeLeft > 0) {
      var k = shakeLeft / CHOP_SHAKE_MS;
      ctx.translate(node.x, node.y);
      ctx.rotate(Math.sin(nowMs / 28) * 0.025 * k);
      ctx.drawImage(img, -w / 2 + Math.sin(nowMs / 28) * 5 * k, -h, w, h);
    } else {
      ctx.drawImage(img, node.x - w / 2, node.y - h, w, h);
    }
    ctx.restore();
    if (!isReady) {
      drawHerbProgressRing(node.x, node.y - h - 12, herbProgressOf(node, nowSec), 2.4);
    }
  }

  // Đợt CHOPWOOD: vòng vàng + "!" + nhãn "Chặt Củi n/3" + vạch tiến độ trên
  // đầu cây chặt — vẽ SAU lớp thực thể (cùng tầng với mũi tên dẫn đường)
  // để cây cảnh/người chơi không che mất dấu hiệu nhiệm vụ. Chỉ hiện khi
  // bước chặt củi đang mở và cây đã sẵn sàng chặt.
  function drawChopHighlights(nowSec) {
    if (!mapData || !mapData.harvestNodes || currentMapId !== 'mieu_hoang') return;
    if (!isChopQuestActive()) return;
    var prog = chopProgress();
    var nowMs = performance.now();
    for (var i = 0; i < mapData.harvestNodes.length; i++) {
      var node = mapData.harvestNodes[i];
      if (node.itemId !== 'bo-cui') continue;
      if (nowSec < (harvestReadyTimes[node.id] || 0)) continue;
      var pulse = 0.75 + Math.sin(nowMs / 280) * 0.25;
      var bob = Math.sin(nowMs / 250 + i) * 4;
      // Vòng vàng nhấp nháy dưới gốc
      ctx.save();
      ctx.globalAlpha = pulse;
      ctx.strokeStyle = '#ffd94d';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(node.x, node.y + 2, 36, 12, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 217, 77, 0.10)';
      ctx.beginPath();
      ctx.ellipse(node.x, node.y + 2, 36, 12, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // "!" nhiệm vụ (cùng dấu với NPC mục tiêu) trên ngọn cây
      drawQuestExclamation(node.x, node.y - 205 + bob);
      // Nhãn + vạch tiến độ bó củi
      var label = 'Chặt Củi ' + prog.chopped + '/' + prog.target;
      ctx.save();
      ctx.font = 'bold 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var ly = node.y - 232 + bob;
      var lw = ctx.measureText(label).width + 12;
      ctx.fillStyle = 'rgba(20, 16, 8, 0.78)';
      ctx.beginPath();
      ctx.roundRect(node.x - lw / 2, ly - 10, lw, 20, 9);
      ctx.fill();
      ctx.fillStyle = '#ffe9a8';
      ctx.fillText(label, node.x, ly);
      // Vạch tiến độ: nền tối + phần vàng theo số bó đã chặt
      var bw = 46, bx = node.x - bw / 2, by = ly + 13;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.fillRect(bx - 1, by - 1, bw + 2, 7);
      ctx.fillStyle = '#ffd94d';
      ctx.fillRect(bx, by, Math.round(bw * prog.chopped / Math.max(1, prog.target)), 5);
      ctx.restore();
    }
  }

  // Đợt 6 (Việc 2 — mục 3): màu đế vật rơi theo loại + phẩm chất
  var DROP_QUALITY_COLORS = {
    common: '#cfd8dc', good: '#7ed491', rare: '#b78bfa', epic: '#ffb74d', legend: '#ff8a65'
  };
  function drawGroundDrop(drop) {
    var def = monstersAPI.ITEM_DEFS[drop.itemId];
    var isCurrency = (drop.itemId === 'linh-thach');
    var flourish = getSettingsCached().flourishEffects !== false;
    var nowMs = performance.now();

    var plateColor = '#55d882';
    if (isCurrency) plateColor = '#ffd94d';
    else if (def && def.type === 'gear') plateColor = DROP_QUALITY_COLORS[def.quality] || '#cfd8dc';
    else if (def && def.type === 'consumable') plateColor = '#7fd4ff';
    else if (def && def.quality && def.type !== 'material') plateColor = DROP_QUALITY_COLORS[def.quality] || plateColor;

    var pulse = flourish ? (1 + Math.sin(nowMs / 320 + drop.x) * 0.08) : 1;

    ctx.save();
    // Đế sáng theo phẩm: quầng mềm + đĩa đặc + viền sáng
    ctx.shadowColor = plateColor;
    ctx.shadowBlur = qualityShadow(12);
    ctx.fillStyle = plateColor;
    ctx.globalAlpha = 0.26;
    ctx.beginPath();
    ctx.ellipse(drop.x, drop.y + 4, 21 * pulse, 9.5 * pulse, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.ellipse(drop.x, drop.y + 4, 14.5 * pulse, 6.5 * pulse, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.strokeStyle = plateColor;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(drop.x, drop.y + 4, 15.5 * pulse, 7 * pulse, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Icon thật 30x30 nổi trên đế
    var iconsImg = assets.icons_sheet;
    var bob = flourish ? Math.sin(nowMs / 300 + drop.x) * 3 : 0;
    if (iconsImg && iconsImg.complete && def) {
      var col = def.iconCol || 0;
      var row = def.iconRow || 0;
      ctx.drawImage(
        iconsImg,
        col * 32, row * 32, 32, 32,
        drop.x - 15, drop.y - 30 + bob, 30, 30
      );
    }

    // Nhãn tên khi người chơi ở gần (<= 150px) — đọc rõ ở 390px
    if (player && def && Math.hypot(player.x - drop.x, player.y - drop.y) <= 150) {
      var label = def.name || drop.itemId;
      if (drop.count && drop.count > 1) label += ' ×' + drop.count;
      ctx.font = 'bold 11px "Be Vietnam Pro", sans-serif';
      ctx.textAlign = 'center';
      ctx.shadowColor = '#000000';
      ctx.shadowBlur = qualityShadow(4);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      var labelY = drop.y - 36 + bob;
      ctx.strokeText(label, drop.x, labelY);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, drop.x, labelY);
    }
    ctx.restore();
  }

  /**
   * Lớp mặt đất của engine VFX K1: runecircle (vòng phù văn + sao tương
   * sinh xoay), ground_motif (hình theo motif hệ), ring chạm đất.
   * Mọi thứ đều xoay/chuyển động theo thời gian sống — không hình tĩnh.
   */
  function renderGroundVfx() {
    var nowSec = performance.now() / 1000;
    for (var i = 0; i < visualEffects.length; i++) {
      var vfx = visualEffects[i];
      var lang = vfx.lang;
      if (!lang) continue;
      var progress = 1.0 - (vfx.timer / vfx.duration);
      var fadeIn = Math.min(1, progress / 0.18);
      var fadeOut = Math.min(1, vfx.timer / Math.min(0.3, vfx.duration * 0.4));
      var alpha = Math.max(0, Math.min(fadeIn, fadeOut));

      if (vfx.kind === 'runecircle') {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = lang.glow;
        ctx.fillStyle = lang.core;
        ctx.shadowColor = lang.glow;
        ctx.shadowBlur = qualityShadow(6);
        var R = vfx.radius || 40;
        // Hai vòng tròn (ellipse theo phối cảnh đất)
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(vfx.x, vfx.y, R, R * 0.42, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.ellipse(vfx.x, vfx.y, R * 0.78, R * 0.78 * 0.42, 0, 0, Math.PI * 2); ctx.stroke();
        // Vạch phù văn xoay quanh vòng ngoài
        var rot = nowSec * 0.9;
        ctx.lineWidth = 2;
        for (var t = 0; t < 10; t++) {
          var ta = rot + (t / 10) * Math.PI * 2;
          var x1 = vfx.x + Math.cos(ta) * R * 0.86, y1 = vfx.y + Math.sin(ta) * R * 0.86 * 0.42;
          var x2 = vfx.x + Math.cos(ta) * R * 0.97, y2 = vfx.y + Math.sin(ta) * R * 0.97 * 0.42;
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        }
        // Sao tương sinh 5 cánh xoay ngược chiều trong lòng vòng
        var rot2 = -nowSec * 0.55;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (var sIdx = 0; sIdx <= 5; sIdx++) {
          var sa = rot2 + ((sIdx * 2) % 5) / 5 * Math.PI * 2 - Math.PI / 2;
          var sx = vfx.x + Math.cos(sa) * R * 0.66, sy = vfx.y + Math.sin(sa) * R * 0.66 * 0.42;
          if (sIdx === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.restore();
      } else if (vfx.kind === 'ground_motif') {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = lang.glow;
        ctx.shadowColor = lang.deep;
        ctx.shadowBlur = qualityShadow(4);
        var grow = 0.55 + 0.45 * Math.min(1, progress / 0.25);
        var motif = lang.motif;
        ctx.lineWidth = 2.2;
        if (motif === 'leaf') {
          // Dây leo: 6 nhánh cong bò ra từ tâm (kế thừa hình bản live của Dây Leo Trói)
          for (var a = 0; a < 6; a++) {
            var ang = a * Math.PI / 3 + Math.sin(nowSec * 2 + a) * 0.05;
            var ex = vfx.x + Math.cos(ang) * 24 * grow, ey = vfx.y + Math.sin(ang) * 12 * grow;
            var mx = vfx.x + Math.cos(ang + 0.5) * 13 * grow, my = vfx.y + Math.sin(ang + 0.5) * 6 * grow;
            ctx.beginPath(); ctx.moveTo(vfx.x, vfx.y); ctx.quadraticCurveTo(mx, my, ex, ey); ctx.stroke();
          }
        } else if (motif === 'blade') {
          for (var b = 0; b < 5; b++) {
            var ba = (b / 5) * Math.PI * 2;
            ctx.beginPath();
            ctx.moveTo(vfx.x + Math.cos(ba) * 6, vfx.y + Math.sin(ba) * 3);
            ctx.lineTo(vfx.x + Math.cos(ba) * 22 * grow, vfx.y + Math.sin(ba) * 11 * grow);
            ctx.stroke();
          }
        } else if (motif === 'drop') {
          for (var c = 0; c < 3; c++) {
            var cr = (6 + c * 7) * grow;
            ctx.beginPath(); ctx.ellipse(vfx.x, vfx.y, cr, cr * 0.42, 0, 0, Math.PI * 2); ctx.stroke();
          }
        } else if (motif === 'flame') {
          for (var f = 0; f < 7; f++) {
            var fa = (f / 7) * Math.PI * 2;
            ctx.beginPath();
            ctx.moveTo(vfx.x, vfx.y);
            ctx.lineTo(vfx.x + Math.cos(fa) * 18 * grow, vfx.y + Math.sin(fa) * 9 * grow);
            ctx.stroke();
          }
        } else {
          // shard/slash: các mảnh nứt tỏa ra
          for (var g2 = 0; g2 < 6; g2++) {
            var ga = (g2 / 6) * Math.PI * 2 + 0.3;
            ctx.beginPath();
            ctx.moveTo(vfx.x + Math.cos(ga) * 4, vfx.y + Math.sin(ga) * 2);
            ctx.lineTo(vfx.x + Math.cos(ga) * 20 * grow, vfx.y + Math.sin(ga) * 10 * grow);
            ctx.stroke();
          }
        }
        ctx.restore();
      } else if (vfx.kind === 'ring' && vfx.ground) {
        renderRingVfx(vfx, progress);
      }
    }
  }

  /** Vòng chấn động nở ra (dùng cho cả lớp đất và lớp không). */
  function renderRingVfx(vfx, progress) {
    var ease = 1 - Math.pow(1 - progress, 2.2);
    var r = (vfx.maxR || 36) * ease;
    var alpha = Math.max(0, 1 - progress);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = vfx.lang.glow;
    ctx.shadowColor = vfx.lang.glow;
    ctx.shadowBlur = qualityShadow(7);
    ctx.lineWidth = 3 * (1 - progress * 0.6);
    ctx.beginPath();
    if (vfx.ground) ctx.ellipse(vfx.x, vfx.y, r, r * 0.42, 0, 0, Math.PI * 2);
    else ctx.arc(vfx.x, vfx.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = alpha * 0.7;
    ctx.beginPath();
    var r2 = r * 0.72;
    if (vfx.ground) ctx.ellipse(vfx.x, vfx.y, r2, r2 * 0.42, 0, 0, Math.PI * 2);
    else ctx.arc(vfx.x, vfx.y, r2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // FX motif 2026-12-26: hạt vẽ đúng hình motif hệ (lá/lửa/giọt/kim/thổ)
  function drawFxParticle(pt, lang, alpha) {
    var motif = lang.motif, sz = Math.max(1.2, pt.size * 2.2);
    ctx.save(); ctx.translate(pt.x, pt.y); ctx.rotate(pt.rot || Math.atan2(pt.vy || 0, pt.vx || 1));
    ctx.globalAlpha = alpha; ctx.fillStyle = lang.core; ctx.strokeStyle = lang.glow;
    ctx.shadowColor = lang.glow; ctx.shadowBlur = qualityShadow(8);
    if (motif === 'leaf') { ctx.beginPath(); ctx.ellipse(0,0,sz,sz*.42,0,0,Math.PI*2); ctx.fill(); ctx.beginPath();ctx.moveTo(-sz,0);ctx.lineTo(sz,0);ctx.stroke(); }
    else if (motif === 'flame') { ctx.beginPath();ctx.moveTo(sz*1.3,0);ctx.quadraticCurveTo(0,-sz, -sz,0);ctx.quadraticCurveTo(0,sz,sz*1.3,0);ctx.fill(); }
    else if (motif === 'drop') { ctx.beginPath();ctx.moveTo(sz*1.25,0);ctx.quadraticCurveTo(-sz*.4,-sz*.75,-sz*.75,0);ctx.quadraticCurveTo(-sz*.4,sz*.75,sz*1.25,0);ctx.fill(); }
    else if (motif === 'blade' || motif === 'shard') { ctx.beginPath();ctx.moveTo(sz*1.35,0);ctx.lineTo(-sz,-sz*.45);ctx.lineTo(-sz*.45,0);ctx.lineTo(-sz,sz*.45);ctx.closePath();ctx.fill(); }
    else { ctx.beginPath();ctx.arc(0,0,sz*.62,0,Math.PI*2);ctx.fill(); }
    ctx.restore();
  }

  function renderCombatVfx() {
    var nowSec = performance.now() / 1000;
    for (var i = 0; i < visualEffects.length; i++) {
      var vfx = visualEffects[i];
      if (vfx.type === 'boss_skill_fx') {
        var bp = 1 - (vfx.timer / (vfx.duration || 1));
        var be = vfx.effect || {};
        var fade = Math.min(1, bp / 0.18) * Math.min(1, vfx.timer / 0.22);
        ctx.save();
        ctx.globalAlpha = Math.max(0, fade) * 0.9;
        ctx.strokeStyle = be.color || '#fff';
        ctx.fillStyle = be.core || '#fff';
        ctx.lineWidth = 3;
        ctx.shadowColor = be.color || '#fff';
        ctx.shadowBlur = qualityShadow(12);
        var rr = (vfx.radius || 70) * (0.35 + bp * 0.65);
        if (be.shape === 'vine') {
          for (var vi = 0; vi < 3; vi++) { var va = bp * 7 + vi * 2.1; ctx.beginPath(); ctx.arc(vfx.x, vfx.y, rr * (0.35 + vi * 0.18), va, va + 1.4); ctx.stroke(); }
        } else if (be.shape === 'ring') {
          ctx.beginPath(); ctx.arc(vfx.x, vfx.y, rr, bp * 5, bp * 5 + Math.PI * 1.45); ctx.stroke();
          ctx.beginPath(); ctx.arc(vfx.x, vfx.y, rr * .58, -bp * 4, -bp * 4 + Math.PI * 1.2); ctx.stroke();
        } else if (be.shape === 'pillar') {
          for (var pi = 0; pi < 4; pi++) { var px = vfx.x + Math.sin(bp * 9 + pi) * rr * .45; ctx.beginPath(); ctx.moveTo(px, vfx.y + 18); ctx.lineTo(px + Math.sin(pi * 2) * 8, vfx.y - rr * (0.4 + bp)); ctx.stroke(); }
          ctx.beginPath(); ctx.arc(vfx.x, vfx.y, rr * .28, 0, Math.PI * 2); ctx.fill();
        } else if (be.shape === 'ripple') {
          ctx.beginPath(); ctx.ellipse(vfx.x, vfx.y, rr, rr * .42, 0, 0, Math.PI * 2); ctx.stroke();
          ctx.beginPath(); ctx.ellipse(vfx.x, vfx.y, rr * .62, rr * .25, 0, 0, Math.PI * 2); ctx.stroke();
        } else {
          for (var ki = 0; ki < 5; ki++) { var ka = ki * 1.25 + bp * 4; var kx = vfx.x + Math.cos(ka) * rr; var ky = vfx.y + Math.sin(ka) * rr * .5; ctx.beginPath(); ctx.moveTo(kx, ky - 24); ctx.lineTo(kx + Math.cos(ka) * 18, ky + 18); ctx.stroke(); }
        }
        ctx.restore();
      } else if (vfx.type === 'slash_crescent') {
        ctx.save();
        var progress = 1.0 - (vfx.timer / vfx.duration);
        ctx.strokeStyle = 'rgba(255, 245, 190, ' + (1.0 - progress) + ')';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        var angle = Math.atan2(vfx.targetY - vfx.y, vfx.targetX - vfx.x);
        var dist = 28 * progress;
        var cx = vfx.x + Math.cos(angle) * dist;
        var cy = vfx.y + Math.sin(angle) * dist;
        ctx.arc(cx, cy, 20, angle - 0.7, angle + 0.7);
        ctx.stroke();
        ctx.restore();
      } else if (vfx.type === 'vine_snare') {
        ctx.save();
        ctx.strokeStyle = '#55d882';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        for (var a = 0; a < 6; a++) {
          var ang = a * Math.PI / 3;
          ctx.moveTo(vfx.x, vfx.y);
          ctx.lineTo(vfx.x + Math.cos(ang) * 24, vfx.y + Math.sin(ang) * 12);
        }
        ctx.stroke();
        ctx.restore();
      } else if (vfx.kind === 'blood') {
        var bAlpha = Math.max(0, Math.min(1, vfx.timer / vfx.duration));
        var mist = ctx.createRadialGradient(vfx.x, vfx.y, 2, vfx.x, vfx.y, vfx.crit ? 34 : 24);
        mist.addColorStop(0, 'rgba(205,30,35,' + (0.5 * bAlpha) + ')');
        mist.addColorStop(1, 'rgba(160,20,25,0)');
        ctx.fillStyle = mist;
        ctx.beginPath(); ctx.arc(vfx.x, vfx.y, vfx.crit ? 34 : 24, 0, Math.PI * 2); ctx.fill();
        if (vfx.drops) {
          for (var bi = 0; bi < vfx.drops.length; bi++) {
            var bd2 = vfx.drops[bi];
            ctx.fillStyle = 'rgba(' + (165 + (bi % 4) * 18) + ',22,28,' + (0.92 * bAlpha) + ')';
            ctx.beginPath();
            ctx.ellipse(bd2.x, bd2.y, bd2.size * 0.72, bd2.size * 1.25, Math.atan2(bd2.vy, bd2.vx), 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = 'rgba(255,150,140,' + (0.55 * bAlpha) + ')';
            ctx.beginPath(); ctx.arc(bd2.x - bd2.size * 0.25, bd2.y - bd2.size * 0.4, bd2.size * 0.28, 0, Math.PI * 2); ctx.fill();
          }
        }
      } else if (vfx.kind === 'blood_splat') {
        var sAlpha = 0.5 * Math.max(0, Math.min(1, vfx.timer / vfx.duration));
        ctx.fillStyle = 'rgba(130,18,24,' + sAlpha + ')';
        for (var si2 = 0; si2 < 5; si2++) {
          var sa = vfx.seed + si2 * 1.7;
          ctx.beginPath();
          ctx.ellipse(vfx.x + Math.cos(sa) * vfx.rx * (0.2 + si2 * 0.16), vfx.y + Math.sin(sa) * vfx.rx * 0.16,
            vfx.rx * (0.42 - si2 * 0.05), vfx.rx * 0.15, sa * 0.4, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (vfx.kind === 'flash') {
        // FX motif 2026-12-26: chớp lõi trắng nóng nở ra rồi tắt
        var fProg = 1 - vfx.timer / vfx.duration, fR = (vfx.radius || 30) * (0.35 + fProg * 0.85);
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        var fg = ctx.createRadialGradient(vfx.x, vfx.y, 0, vfx.x, vfx.y, fR);
        fg.addColorStop(0, 'rgba(255,255,255,' + (0.9 * (1-fProg)).toFixed(3) + ')');
        fg.addColorStop(0.35, vfx.lang.core); fg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = 0.75 * (1 - fProg); ctx.fillStyle = fg;
        ctx.beginPath(); ctx.arc(vfx.x, vfx.y, fR, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      } else if (vfx.kind === 'burst') {
        // Bùng hạt motif: vệt đuôi + hình motif hệ, cộng sáng, mờ theo tuổi
        var bAlpha = Math.max(0, vfx.timer / vfx.duration);
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
        for (var bp = 0; bp < (vfx.particles || []).length; bp++) {
          var pt = vfx.particles[bp];
          ctx.globalAlpha = bAlpha * 0.55; ctx.strokeStyle = vfx.lang.glow; ctx.lineWidth = Math.max(1, pt.size * 1.15);
          ctx.beginPath(); ctx.moveTo(pt.x - (pt.vx || 0) * 0.055, pt.y - (pt.vy || 0) * 0.055); ctx.lineTo(pt.x, pt.y); ctx.stroke();
          drawFxParticle(pt, vfx.lang, bAlpha);
        }
        ctx.restore();
      } else if (vfx.kind === 'ring' && !vfx.ground) {
        renderRingVfx(vfx, 1.0 - (vfx.timer / vfx.duration));
      } else if (vfx.kind === 'gather') {
        // Tụ linh khí: hạt xoáy vào điểm phát, nhân sáng lớn dần theo tiến độ vận
        var gProg = 1.0 - (vfx.timer / vfx.duration);
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        for (var gp = 0; gp < (vfx.particles || []).length; gp++) {
          var gpt = vfx.particles[gp];
          var gAng = gpt.ang + nowSec * gpt.speed;
          var gRad = gpt.rad * (1 - gProg * 0.82);
          var gx = vfx.x + Math.cos(gAng) * gRad;
          var gy = vfx.y + Math.sin(gAng) * gRad * 0.7;
          ctx.globalAlpha = 0.35 + gProg * 0.65;
          ctx.fillStyle = vfx.lang.core;
          ctx.shadowColor = vfx.lang.glow;
          ctx.shadowBlur = qualityShadow(6);
          ctx.beginPath();
          ctx.arc(gx, gy, gpt.size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 0.25 + gProg * 0.55;
        ctx.fillStyle = vfx.lang.glow;
        ctx.beginPath();
        ctx.arc(vfx.x, vfx.y, 3 + gProg * 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (vfx.kind === 'swirl') {
        // Vòng xoáy/trận xoay: 3 cung xoay thật quanh tâm
        var sProg = 1.0 - (vfx.timer / vfx.duration);
        var sAlpha = Math.min(1, sProg / 0.15) * Math.min(1, vfx.timer / 0.3);
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = Math.max(0, sAlpha);
        ctx.strokeStyle = vfx.lang.glow;
        ctx.shadowColor = vfx.lang.glow;
        ctx.shadowBlur = qualityShadow(6);
        ctx.lineWidth = 2.4;
        var sR = vfx.radius || 34;
        for (var sw = 0; sw < 3; sw++) {
          var sA0 = nowSec * 3.4 + sw * (Math.PI * 2 / 3);
          ctx.beginPath();
          ctx.ellipse(vfx.x, vfx.y, sR, sR * 0.45, 0, sA0, sA0 + Math.PI * 0.85);
          ctx.stroke();
        }
        ctx.restore();
      } else if (vfx.kind === 'rain') {
        // Mưa đạn: giọt rơi có vệt, màu theo hệ, chạm đất tắt
        ctx.save();
        ctx.strokeStyle = vfx.lang.core;
        ctx.shadowColor = vfx.lang.glow;
        ctx.shadowBlur = qualityShadow(5);
        ctx.lineWidth = 2;
        var drops = vfx.drops || [];
        for (var rd = 0; rd < drops.length; rd++) {
          var dr = drops[rd];
          ctx.globalAlpha = 0.85;
          ctx.beginPath();
          ctx.moveTo(dr.x + 3, dr.y - 13);
          ctx.lineTo(dr.x, dr.y);
          ctx.stroke();
          if (dr.groundY - dr.y < 18) { ctx.globalAlpha = 0.45; ctx.beginPath(); ctx.ellipse(dr.x, dr.groundY, 7, 3, 0, 0, Math.PI * 2); ctx.stroke(); }
        }
        ctx.restore();
      } else if (vfx.kind === 'streak') {
        // Vệt lướt theo quỹ đạo cong bậc hai: đầu sao chổi + đuôi thon mờ dần
        var tProg = 1.0 - (vfx.timer / vfx.duration);
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        var SEG = 14;
        for (var sg = 1; sg <= SEG; sg++) {
          var t1 = tProg * (sg / SEG);
          var t0 = tProg * ((sg - 1) / SEG);
          var qx1 = (1 - t1) * (1 - t1) * vfx.x0 + 2 * (1 - t1) * t1 * vfx.cx + t1 * t1 * vfx.x1;
          var qy1 = (1 - t1) * (1 - t1) * vfx.y0 + 2 * (1 - t1) * t1 * vfx.cy + t1 * t1 * vfx.y1;
          var qx0 = (1 - t0) * (1 - t0) * vfx.x0 + 2 * (1 - t0) * t0 * vfx.cx + t0 * t0 * vfx.x1;
          var qy0 = (1 - t0) * (1 - t0) * vfx.y0 + 2 * (1 - t0) * t0 * vfx.cy + t0 * t0 * vfx.y1;
          var segA = (sg / SEG) * (sg / SEG);
          ctx.strokeStyle = vfx.lang.glow;
          ctx.globalAlpha = segA * 0.85;
          ctx.lineWidth = 1 + 4.5 * segA;
          ctx.shadowColor = vfx.lang.glow;
          ctx.shadowBlur = qualityShadow(6);
          ctx.beginPath(); ctx.moveTo(qx0, qy0); ctx.lineTo(qx1, qy1); ctx.stroke();
        }
        var hx = (1 - tProg) * (1 - tProg) * vfx.x0 + 2 * (1 - tProg) * tProg * vfx.cx + tProg * tProg * vfx.x1;
        var hy = (1 - tProg) * (1 - tProg) * vfx.y0 + 2 * (1 - tProg) * tProg * vfx.cy + tProg * tProg * vfx.y1;
        ctx.globalAlpha = 1;
        ctx.fillStyle = vfx.lang.core;
        ctx.beginPath(); ctx.arc(hx, hy, 4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      } else if (vfx.kind === 'crescent') {
        // Vệt chém cong thon hai đầu: dải lưỡi liềm quét từ góc bắt đầu sang góc kết,
        // bề dày phình ở giữa và thon về hai đầu, lõi trắng nóng + viền hào quang hệ.
        var cProg = 1.0 - (vfx.timer / vfx.duration);
        var cAngle = Math.atan2(vfx.targetY - vfx.y, vfx.targetX - vfx.x);
        var sweep = Math.PI * 0.95;
        var a0 = cAngle - sweep / 2 + sweep * cProg * 0.55;
        var a1 = a0 + sweep * 0.62;
        var cR = 30 * (vfx.scale || 1);
        var cFade = Math.sin(Math.min(1, cProg * 1.15) * Math.PI);
        ctx.save();
        ctx.translate(vfx.x + Math.cos(cAngle) * 10, vfx.y + Math.sin(cAngle) * 10);
        for (var pass = 0; pass < 2; pass++) {
          ctx.beginPath();
          var STEPS = 12;
          for (var ci = 0; ci <= STEPS; ci++) {
            var ct = ci / STEPS;
            var ca = a0 + (a1 - a0) * ct;
            var wHalf = Math.sin(ct * Math.PI) * (pass === 0 ? 5.2 : 2.4) * (vfx.scale || 1);
            var px = Math.cos(ca) * (cR + wHalf), py = Math.sin(ca) * (cR + wHalf);
            if (ci === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
          for (var cj = STEPS; cj >= 0; cj--) {
            var ct2 = cj / STEPS;
            var ca2 = a0 + (a1 - a0) * ct2;
            var wHalf2 = Math.sin(ct2 * Math.PI) * (pass === 0 ? 5.2 : 2.4) * (vfx.scale || 1);
            ctx.lineTo(Math.cos(ca2) * (cR - wHalf2), Math.sin(ca2) * (cR - wHalf2));
          }
          ctx.closePath();
          ctx.globalAlpha = cFade * (pass === 0 ? 0.55 : 0.95);
          ctx.fillStyle = pass === 0 ? vfx.lang.glow : vfx.lang.core;
          ctx.shadowColor = vfx.lang.glow;
          ctx.shadowBlur = qualityShadow(pass === 0 ? 10 : 4);
          ctx.fill();
        }
        ctx.restore();
      } else if (vfx.kind === 'sword_arc') {
        // Vệt kiếm đòn thường (SWINGFIX): dải cung thon hai đầu chạy dọc
        // quỹ đạo lưỡi vừa quét — từng đoạn cung có bề dày phình ở giữa
        // dải và thon về hai đầu, sáng mạnh nhất ở nửa cuối (nơi lưỡi vừa
        // đi qua), lõi trắng nóng trong hào quang màu hệ; mờ dần 0,17s.
        var saProg = 1.0 - (vfx.timer / vfx.duration);
        var saFade = Math.pow(1 - saProg, 0.75) * Math.min(1, saProg / 0.12 + 0.25);
        var saR = 26;
        var saA0 = vfx.a0 * Math.PI / 180;
        var saSweep = vfx.sweep * Math.PI / 180;
        ctx.save();
        ctx.lineCap = 'round';
        for (var saPass = 0; saPass < 2; saPass++) {
          var SEG2 = 12;
          for (var si = 0; si < SEG2; si++) {
            var st = si / SEG2;
            var segA0 = saA0 + saSweep * st;
            var segA1 = saA0 + saSweep * ((si + 1) / SEG2);
            var taper = Math.sin((st + 0.5 / SEG2) * Math.PI);
            var headW = 0.35 + 0.65 * st;
            ctx.beginPath();
            ctx.arc(vfx.x, vfx.y, saR, segA0, segA1, vfx.sweep < 0);
            ctx.strokeStyle = saPass === 0 ? vfx.lang.glow : vfx.lang.core;
            ctx.globalAlpha = saFade * headW * (saPass === 0 ? 0.38 : 0.92);
            ctx.lineWidth = (saPass === 0 ? 9.5 : 4.6) * taper + 0.6;
            ctx.shadowColor = vfx.lang.glow;
            ctx.shadowBlur = qualityShadow(saPass === 0 ? 9 : 3);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    // Đạn chiêu: vệt đuôi mờ dần + đầu đạn theo motif hệ (K1 thay vòng tròn lá cũ)
    for (var p = 0; p < projectiles.length; p++) {
      var proj = projectiles[p];
      var pLang = fxLang(proj.element);
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      var pg = ctx.createRadialGradient(proj.x, proj.y, 0, proj.x, proj.y, 24);
      pg.addColorStop(0, pLang.core); pg.addColorStop(0.35, pLang.glow); pg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.5; ctx.fillStyle = pg; ctx.beginPath(); ctx.arc(proj.x, proj.y, 24, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
      // Vệt đuôi: dải nối các điểm đã ghi, mảnh và mờ dần về đuôi
      if (proj.trail && proj.trail.length > 1) {
        ctx.lineCap = 'round';
        for (var ti = 1; ti < proj.trail.length; ti++) {
          var tA = ti / proj.trail.length;
          ctx.strokeStyle = pLang.glow;
          ctx.globalAlpha = tA * 0.5;
          ctx.lineWidth = 1 + 4 * tA;
          ctx.beginPath();
          ctx.moveTo(proj.trail[ti - 1].x, proj.trail[ti - 1].y);
          ctx.lineTo(proj.trail[ti].x, proj.trail[ti].y);
          ctx.stroke();
        }
      }
      // Đầu đạn theo motif ngôn ngữ hình của hệ
      ctx.globalAlpha = 1;
      ctx.fillStyle = pLang.core;
      ctx.shadowColor = pLang.glow;
      ctx.shadowBlur = qualityShadow(9);
      var headAng = proj.trail && proj.trail.length > 1
        ? Math.atan2(proj.y - proj.trail[0].y, proj.x - proj.trail[0].x) : 0;
      var motif = pLang.motif;
      if (motif === 'leaf') {
        ctx.translate(proj.x, proj.y);
        ctx.rotate(headAng);
        ctx.beginPath();
        ctx.ellipse(0, 0, 8, 4.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = pLang.deep;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(-7, 0); ctx.lineTo(7, 0); ctx.stroke();
      } else if (motif === 'blade') {
        ctx.translate(proj.x, proj.y);
        ctx.rotate(headAng);
        ctx.beginPath();
        ctx.moveTo(9, 0); ctx.lineTo(-6, -3.4); ctx.lineTo(-3.4, 0); ctx.lineTo(-6, 3.4);
        ctx.closePath(); ctx.fill();
      } else if (motif === 'flame') {
        ctx.beginPath(); ctx.arc(proj.x, proj.y, 6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = pLang.glow;
        ctx.beginPath(); ctx.arc(proj.x - Math.cos(headAng) * 4, proj.y - Math.sin(headAng) * 4, 3.6, 0, Math.PI * 2); ctx.fill();
      } else if (motif === 'drop') {
        ctx.beginPath(); ctx.arc(proj.x, proj.y, 5.6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath(); ctx.arc(proj.x - 1.8, proj.y - 1.8, 1.8, 0, Math.PI * 2); ctx.fill();
      } else if (motif === 'shard') {
        ctx.translate(proj.x, proj.y);
        ctx.rotate(headAng + Math.PI / 4);
        ctx.fillRect(-4.4, -4.4, 8.8, 8.8);
      } else {
        ctx.beginPath(); ctx.arc(proj.x, proj.y, 6, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }

    // Thanh vận chiêu trên đầu nhân vật khi đang vận chiêu (hồ sơ 52§3, bản K1):
    // viền theo màu hệ + phần đã vận sáng lõi; hết vận là chiêu phát ngay.
    if (castState && player) {
      var csProg = 1 - Math.max(0, castState.timer) / Math.max(0.01, castState.total);
      var csLang = fxLang(skillsAPI ? skillsAPI.elementOf(castState.def) : 'neutral');
      var barW = 46, barH = 5.5;
      var barX = player.x - barW / 2, barY = player.y - 138;
      ctx.save();
      ctx.fillStyle = 'rgba(8, 10, 14, 0.72)';
      ctx.beginPath(); ctx.rect(barX - 1.5, barY - 1.5, barW + 3, barH + 3); ctx.fill();
      ctx.fillStyle = csLang.deep;
      ctx.beginPath(); ctx.rect(barX, barY, barW, barH); ctx.fill();
      ctx.fillStyle = csLang.core;
      ctx.shadowColor = csLang.glow;
      ctx.shadowBlur = qualityShadow(6);
      ctx.beginPath(); ctx.rect(barX, barY, barW * Math.min(1, csProg), barH); ctx.fill();
      ctx.restore();
    }
  }

  function renderFloatingTexts() {
    ctx.save();
    for (var i = 0; i < floatingTexts.length; i++) {
      var ft = floatingTexts[i];
      var alpha = Math.max(0, ft.timer / ft.duration);

      if (ft.customColor) {
        ctx.fillStyle = ft.customColor;
        ctx.font = 'bold 13px "Noto Serif", serif';
      } else if (ft.type === 'player_damage') {
        ctx.fillStyle = 'rgba(240, 70, 70, ' + alpha + ')';
        ctx.font = 'bold 15px "Noto Serif", serif';
      } else if (ft.isCrit) {
        ctx.fillStyle = 'rgba(255, 220, 80, ' + alpha + ')';
        ctx.font = 'bold 19px "Noto Serif", serif';
      } else {
        ctx.fillStyle = 'rgba(85, 216, 130, ' + alpha + ')';
        ctx.font = 'bold 14px "Noto Serif", serif';
      }

      ctx.shadowColor = '#000000';
      ctx.shadowBlur = qualityShadow(4);
      ctx.textAlign = 'center';
      ctx.fillText(ft.text, ft.x, ft.y);
    }
    ctx.restore();
  }

  function drawQuestExclamation(x, y) {
    ctx.save();
    ctx.shadowColor = 'rgba(243, 217, 78, 0.85)';
    ctx.shadowBlur = qualityShadow(12);
    ctx.fillStyle = '#8a2b22';
    ctx.strokeStyle = '#f3d94e';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(x, y, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fff7dd';
    ctx.beginPath();
    ctx.rect(x - 1.8, y - 6.5, 3.6, 6.5);
    ctx.arc(x, y + 3.2, 1.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawGuidanceArrow(fromX, fromY, toX, toY, style) {
    var angle = Math.atan2(toY - fromY, toX - fromX);
    var dist = Math.hypot(toX - fromX, toY - fromY);
    if (dist < 70) return;

    var radius = 48;
    var arrowX = fromX + Math.cos(angle) * radius;
    var arrowY = fromY - 30 + Math.sin(angle) * radius;

    ctx.save();
    ctx.translate(arrowX, arrowY);
    ctx.rotate(angle);
    // P2B: mũi tên điểm tử truyền bảng màu riêng; mũi tên nhiệm vụ giữ nguyên vàng.
    ctx.shadowColor = (style && style.shadow) || 'rgba(218, 175, 55, 0.8)';
    ctx.shadowBlur = qualityShadow(8);
    ctx.fillStyle = (style && style.fill) || '#f3d94e';
    ctx.strokeStyle = (style && style.stroke) || '#5d4a1e';
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-6, -8);
    ctx.lineTo(-2, 0);
    ctx.lineTo(-6, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawHintChip(x, y, text) {
    ctx.save();
    ctx.font = '11px "Noto Serif", serif';
    var textMetrics = ctx.measureText(text);
    var boxW = textMetrics.width + 12;
    var boxH = 18;

    ctx.fillStyle = 'rgba(20, 26, 20, 0.85)';
    ctx.strokeStyle = '#c9a227';
    ctx.lineWidth = 1;

    ctx.beginPath();
    ctx.roundRect(x - boxW / 2, y - boxH / 2, boxW, boxH, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fff4d0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  /**
   * Đợt 3 (Note 4): biển chỉ tên tại MỌI điểm chuyển map.
   * Biển gỗ trong thế giới (cột + bảng + tên map đích) vẽ thường trực;
   * khi nhân vật tới gần (<= 320px) hiện thêm bảng tên cỡ lớn theo không gian
   * màn hình để đọc rõ ở bề ngang điện thoại 390px.
   */
  function collectGateSigns() {
    var signs = [];
    if (!mapData) return signs;
    var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : null;
    function destName(id) {
      var m = holder && holder.getMap ? holder.getMap(id) : null;
      return m ? m.name : id;
    }
    if (mapData.exits) {
      for (var i = 0; i < mapData.exits.length; i++) {
        var ex = mapData.exits[i];
        if (ex.targetMap && ex.rect) {
          // Cửa Đại Điện đã có biển tên riêng ngay cửa (plaque) — không cắm thêm biển cổng trùng
          if (ex.targetMap === 'dai-dien') continue;
          // Đợt 6: nếu đã có điểm tương tác cửa cùng đích ngay tại cổng thì chỉ giữ MỘT biển (biển cửa)
          var ecx = ex.rect.x + ex.rect.w / 2;
          var ecy = ex.rect.y + ex.rect.h / 2;
          var hasDoorSign = false;
          if (mapData.interactables) {
            for (var di = 0; di < mapData.interactables.length; di++) {
              var dit = mapData.interactables[di];
              if (dit.targetMap === ex.targetMap && Math.hypot(dit.x - ecx, dit.y - ecy) < 90) { hasDoorSign = true; break; }
            }
          }
          if (hasDoorSign) continue;
          var sx = ex.rect.x + ex.rect.w / 2;
          var sy = ex.rect.y + ex.rect.h / 2;
          // Cổng sát mép bản đồ: cắm biển lùi vào trong để không bị cắt khỏi khung hình
          if (ex.rect.y <= 2) sy = ex.rect.y + ex.rect.h + 36;
          else if (ex.rect.y + ex.rect.h >= mapData.height - 2) sy = ex.rect.y - 36;
          if (ex.rect.x <= 2) sx = ex.rect.x + ex.rect.w + 36;
          else if (ex.rect.x + ex.rect.w >= mapData.width - 2) sx = ex.rect.x - 36;
          signs.push({ x: sx, y: sy, label: destName(ex.targetMap), kind: 'gate' });
        }
      }
    }
    if (mapData.interactables) {
      for (var j = 0; j < mapData.interactables.length; j++) {
        var it = mapData.interactables[j];
        if (it.action === 'door_enter') {
          // Đợt 6 & DANMAP: biển cửa ghi đúng đích
          if (it.targetMap === 'dai-dien') {
            signs.push({ x: it.x + 118, y: it.y - 40, label: 'Đại Điện', kind: 'plaque' });
          } else if (it.targetMap === 'phong-luyen-dan' || it.targetMap === 'dan-phong') {
            signs.push({ x: it.x, y: it.y - 40, label: 'Đan Phòng', kind: 'plaque' });
          } else {
            signs.push({ x: it.x, y: it.y - 46, label: 'Ra ' + destName(it.targetMap), kind: 'plaque' });
          }
        } else if (it.action === 'door_exit') {
          signs.push({ x: it.x, y: it.y - 46, label: 'Ra Sơn Môn', kind: 'plaque' });
        } else if (it.action === 'open_teleport') {
          signs.push({ x: it.x, y: it.y - 96, label: 'Đài Truyền Tống', kind: 'plaque' });
        } else if (it.action === 'lo_ren') {
          // Đợt N1: biển tên lò rèn (chưa có hình lò riêng — ghi nợ hình).
          signs.push({ x: it.x, y: it.y - 46, label: 'Lò Rèn', kind: 'plaque' });
        } else if (it.action === 'modau_matam_house') {
          // MATAM-FIX 2026-12-27: biển nhà Mã Tam trên nhà trong tranh nền
          // (standee miếu tái dùng đã gỡ), treo trước nhà phía trên điểm đối đầu.
          signs.push({ x: it.x, y: it.y - 128, label: 'Nhà Mã Tam', kind: 'plaque' });
        } else if (it.action === 'bang_don_hang') {
          // Đợt N1: biển tên bảng đơn hàng (chưa có hình bảng riêng — ghi nợ hình).
          signs.push({ x: it.x, y: it.y - 46, label: 'Bảng Đơn Hàng', kind: 'plaque' });
        }
      }
    }
    // Đợt DANMAP-WIDE: biển chỉ dẫn trong Phòng Luyện Đan (map 1600x800)
    if (mapData.id === 'phong-luyen-dan' || currentMapId === 'phong-luyen-dan') {
      signs.push({ x: 800, y: 75, label: 'ĐAN PHÒNG', kind: 'plaque' });
      signs.push({ x: 800, y: 350, label: 'Đan Lô', kind: 'plaque' });
      signs.push({ x: 1320, y: 240, label: 'Nhiệm Vụ', kind: 'plaque' });
      signs.push({ x: 260, y: 240, label: 'Tiêu Độc', kind: 'plaque' });
    }
    // Đài Truyền Tống: bia đá ghi từng điểm đến quanh đài (thấy trước khi dùng)
    if (mapData.id === 'dai-truyen-tong' || currentMapId === 'dai-truyen-tong') {
      signs.push({ x: 268, y: 300, label: 'Miếu Hoang', kind: 'stele' });
      signs.push({ x: 692, y: 300, label: 'Rừng Độc Thanh Tụy', kind: 'stele' });
      signs.push({ x: 480, y: 486, label: 'Sơn Môn', kind: 'stele' });
      signs.push({ x: 150, y: 180, label: 'Hồ Băng Hàn Kính', kind: 'stele' });
      signs.push({ x: 810, y: 180, label: 'Mỏ Lửa Xích Diệm', kind: 'stele' });
      signs.push({ x: 150, y: 486, label: 'Hoang Mạc Hoàng Sa', kind: 'stele' });
      signs.push({ x: 810, y: 486, label: 'Kiếm Trủng Huyền Thiết', kind: 'stele' });
    }
    return signs;
  }

  function drawOneSign(s) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (s.kind === 'gate') {
      // Cột gỗ + bảng gỗ treo
      ctx.fillStyle = 'rgba(10, 12, 8, 0.35)';
      ctx.beginPath();
      ctx.ellipse(s.x, s.y + 26, 20, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6d4c2f';
      ctx.fillRect(s.x - 3, s.y - 16, 6, 42);
      ctx.font = 'bold 15px "Noto Serif", serif';
      var gw = ctx.measureText(s.label).width + 26;
      ctx.fillStyle = '#7d5a36';
      ctx.strokeStyle = '#4a3220';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(s.x - gw / 2, s.y - 44, gw, 30, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffe9b0';
      ctx.fillText(s.label, s.x, s.y - 29);
    } else if (s.kind === 'plaque') {
      ctx.font = 'bold 15px "Noto Serif", serif';
      var pw = ctx.measureText(s.label).width + 26;
      ctx.fillStyle = 'rgba(74, 32, 24, 0.92)';
      ctx.strokeStyle = '#c9a227';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(s.x - pw / 2, s.y - 15, pw, 30, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffd977';
      ctx.fillText(s.label, s.x, s.y);
    } else { // stele — bia đá nhỏ
      ctx.font = 'bold 13px "Noto Serif", serif';
      var sw = ctx.measureText(s.label).width + 20;
      ctx.fillStyle = 'rgba(96, 104, 100, 0.95)';
      ctx.strokeStyle = '#3f4a44';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(s.x - sw / 2, s.y - 14, sw, 28, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#eaf5ec';
      ctx.fillText(s.label, s.x, s.y);
    }
    ctx.restore();
  }

  function drawGateSigns() {
    var signs = collectGateSigns();
    for (var i = 0; i < signs.length; i++) drawOneSign(signs[i]);
  }

  /**
   * Đợt 6 (Việc 1 — mục 12): mũi tên CHỈ XUỐNG động tại mọi điểm chuyển map:
   * mọi exit của map hiện tại + cửa tòa nhà (door_enter) + đài truyền tống (teleport).
   * Chevron đôi trắng-xanh ngọc viền tối, nảy nhẹ — khác hẳn mũi tên dẫn nhiệm vụ
   * (tam giác vàng ở chân nhân vật). Ẩn khi đang mờ chuyển map.
   */
  function drawEntranceArrows() {
    if (!mapData || !player) return;
    if (mapFade && (mapFade.alpha > 0.02 || mapFade.dir !== 0)) return;
    var flourish = getSettingsCached().flourishEffects !== false;
    var t = performance.now() / 1000;
    var bounce = flourish ? Math.sin(t * 3.2) * 4 : 0;

    var points = [];
    if (mapData.exits) {
      for (var i = 0; i < mapData.exits.length; i++) {
        var ex = mapData.exits[i];
        if (ex.rect) points.push({ x: ex.rect.x + ex.rect.w / 2, y: ex.rect.y + ex.rect.h / 2 });
      }
    }
    if (mapData.interactables) {
      for (var j = 0; j < mapData.interactables.length; j++) {
        var it = mapData.interactables[j];
        if (it.action === 'door_enter' || it.action === 'door_exit' || it.action === 'teleport' || it.action === 'open_teleport') {
          points.push({ x: it.x, y: it.y - 6 });
        }
      }
    }

    for (var p = 0; p < points.length; p++) {
      var px = points[p].x;
      var py = points[p].y - 30 + bounce;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (var c = 0; c < 2; c++) {
        var cy = py + c * 11;
        ctx.beginPath();
        ctx.moveTo(px - 13, cy);
        ctx.lineTo(px, cy + 10);
        ctx.lineTo(px + 13, cy);
        ctx.strokeStyle = 'rgba(10, 20, 24, 0.9)';
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(px - 13, cy);
        ctx.lineTo(px, cy + 10);
        ctx.lineTo(px + 13, cy);
        ctx.strokeStyle = c === 0 ? '#aef3ff' : '#4fd8ef';
        ctx.lineWidth = 3.2;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** Bảng tên cỡ lớn (không gian màn hình) cho cổng gần nhất — đọc rõ ở 390px. */
  function drawSignPlate() {
    if (!player) return;
    var signs = collectGateSigns();
    var best = null, bestD = 330;
    for (var i = 0; i < signs.length; i++) {
      // Đợt 6: bảng lớn chỉ dành cho biển cổng — biển cửa (plaque) đã nằm ngay tại cửa, hiện thêm bảng lớn là trùng hai lớp
      if (signs[i].kind !== 'gate') continue;
      var d = Math.hypot(player.x - signs[i].x, player.y - signs[i].y);
      if (d < bestD) { bestD = d; best = signs[i]; }
    }
    // Đợt 6: đứng sát cổng (dưới 190px) thì biển gỗ tại cổng đã đọc rõ — ẩn bảng lớn để không trùng hai lớp cùng một tên
    if (best && bestD < 190) return;
    if (!best) return;
    var sx = (best.x - camera.x) * camera.scale;
    var sy = (best.y - camera.y) * camera.scale - 58;
    ctx.save();
    ctx.font = 'bold 17px "Noto Serif", serif';
    var tw = ctx.measureText(best.label).width;
    var bw = tw + 34, bh = 38;
    // Đợt RETINA: kẹp theo chiều rộng CSS — canvas.width giờ là điểm ảnh thật.
    var bx = Math.max(8, Math.min(canvasCssW - bw - 8, sx - bw / 2));
    var by = Math.max(8, sy - bh);
    ctx.fillStyle = 'rgba(46, 32, 18, 0.94)';
    ctx.strokeStyle = '#c9a227';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ffe9b0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(best.label, bx + bw / 2, by + bh / 2 + 1);
    ctx.restore();
  }

  function drawExitChip(x, y, text) {
    ctx.save();
    ctx.font = 'bold 13px "Noto Serif", serif';
    var textMetrics = ctx.measureText(text);
    var boxW = textMetrics.width + 24;
    var boxH = 28;

    ctx.fillStyle = 'rgba(20, 26, 20, 0.88)';
    ctx.strokeStyle = '#c9a227';
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    ctx.roundRect(x - boxW / 2, y - boxH / 2, boxW, boxH, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fff4d0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  function getDirFromVelocity(vx, vy) {
    var angle = Math.atan2(vy, vx);
    var octant = Math.round((8 * angle) / (2 * Math.PI) + 8) % 8;
    var dirMap = [2, 1, 0, 7, 6, 5, 4, 3];
    return dirMap[octant] !== undefined ? dirMap[octant] : 0;
  }

  // Đợt ONLINE chặng 1: người chơi khác trong cùng map (net.js đẩy vào qua
  // setRemotePlayers; rỗng = game đơn, không vẽ gì).
  var remotePlayers = [];
  var remoteAnimState = {};

  var EngineAPI = {
    init: initEngine,
    start: start,
    stop: stop,
    triggerPathTo: triggerPathTo,
    getDirFromVelocity: getDirFromVelocity,
    getSmoothMotion: function () {
      return {
        heading: smoothHeading,
        moveVec: { x: smoothMoveVec.x, y: smoothMoveVec.y },
        walkDist: walkDist
      };
    },
    getCamera: function () { return camera; },
    setQuality: setQuality,
    getQuality: function () { return currentQuality; },
    castSkill: castSkill,
    // Đợt K1: móc kiểm thử renderer VFX + đọc trạng thái vận chiêu/hồi chiêu
    debugSpawnVfx: debugSpawnVfx,
    getCastState: function () {
      return castState ? { skillId: castState.def.id, timer: castState.timer, total: castState.total } : null;
    },
    getSkillCds: function () { return Object.assign({}, skillCds); },
    // Đợt K2: móc kiểm thử Liên Hoàn + khung tung chiêu + tỉ lệ Hài Hòa
    getLienHoan: function () {
      return { elem: lienHoanState.elem, stacks: lienHoanState.stacks };
    },
    getSkillCastAnim: function () {
      return skillCastAnim ? { skillId: skillCastAnim.def.id, row: skillCastAnim.row, timer: skillCastAnim.timer, duration: skillCastAnim.duration } : null;
    },
    // Đợt SWINGFIX: móc kiểm thử nhịp vung đòn thường (cùng mẫu getSkillCastAnim)
    getBasicSwing: function () {
      return basicSwing ? { timer: basicSwing.timer, duration: basicSwing.duration, struck: basicSwing.struck } : null;
    },
    getHarmonyRatio: function () {
      return (stateAPI && player) ? stateAPI.harmonyRatio(player.paths) : null;
    },
    handleRevive: handleRevive,
    setPlayer: function (p) { player = p; },
    getPlayer: function () { return player; },
    // Đợt ONLINE chặng 1: nhận danh sách người chơi khác (net.js đẩy vào).
    setRemotePlayers: function (list) {
      remotePlayers = Array.isArray(list) ? list : [];
      var seen = {};
      for (var i = 0; i < remotePlayers.length; i++) seen[remotePlayers[i].id] = true;
      for (var id in remoteAnimState) if (!seen[id]) delete remoteAnimState[id];
    },
    getRemotePlayers: function () { return remotePlayers; },
    isDanLoBurning: isDanLoBurning,
    switchMap: switchMap,
    teleportTo: teleportTo,
    spawnFloatingText: spawnFloatingText,
    spawnDamageNumber: spawnDamageNumber, // BLOOD-FX móc kiểm chứng
    handleNpcTalked: handleNpcTalked,
    getCurrentMap: function () { return mapData; },
    getCurrentMapId: function () { return currentMapId; },
    getCurrentZone: getCurrentZone,
    getQuestTargetInfo: getQuestTargetInfo,
    resolveQuestDestination: resolveQuestDestination,
    findRoute: findRoute,
    findGuidanceHop: findGuidanceHop,
    collectGateSigns: collectGateSigns,
    getFieldMonsters: function () { return fieldMonsters; },
    // Kiểm chứng sprite quái nạp đúng khóa (bắt lỗi lệch khóa nạp/tra cứu như Đợt 3)
    getMonsterSheetStatus: function () {
      var alias = { thao_tinh: 'thaotinh_sheet', nhen_xanh: 'nhenxanh_sheet', co_thu_yeu: 'cothuye_sheet' };
      var out = {};
      var species = (monstersAPI && monstersAPI.SPECIES) ? monstersAPI.SPECIES : {};
      for (var sid in species) {
        var img = assets[sid + '_sheet'] || (alias[sid] ? assets[alias[sid]] : null);
        out[sid] = !!(img && img.complete && img.naturalWidth > 0);
        if (species[sid].skillAsset) {
          var skImg = assets[sid + '_skill_sheet'];
          out[sid + '_skill'] = !!(skImg && skImg.complete && skImg.naturalWidth > 0);
        }
      }
      return out;
    },
    getGroundDrops: function () { return groundDrops; },
    // Đợt P2C: móc hẹp cho Tháp Thí Luyện (js/thap-tu-luyen.js). Chỉ sinh/thu
    // quái mang nhãn tháp trong fieldMonsters hiện có — không đổi cách quái
    // được cập nhật, vẽ, rơi đồ hay hồi sinh của map thường.
    tower: {
      spawn: spawnTowerMonster,
      remove: removeTowerMonster,
      clear: clearTowerMonsters,
      getMonsters: function () {
        var out = [];
        for (var i = 0; i < fieldMonsters.length; i++) {
          if (fieldMonsters[i] && fieldMonsters[i].towerTag) out.push(fieldMonsters[i]);
        }
        return out;
      }
    },
    // Đợt BI-CANH-VO-HAN: móc hẹp cho Bí Cảnh Vô Hạn (js/vo-han.js). Chỉ
    // sinh/thu quái mang nhãn bí cảnh trong fieldMonsters hiện có — không
    // đổi cách quái được cập nhật, vẽ, rơi đồ hay hồi sinh của map thường.
    dungeon: {
      spawn: spawnDungeonMonster,
      remove: removeDungeonMonster,
      clear: clearDungeonMonsters,
      getMonsters: function () {
        var out = [];
        for (var i = 0; i < fieldMonsters.length; i++) {
          if (fieldMonsters[i] && fieldMonsters[i].dungeonTag) out.push(fieldMonsters[i]);
        }
        return out;
      }
    },
    // P2D: móc hẹp cho Luận Võ.
    luanVo: {
      spawn: spawnLuanVoBot,
      remove: removeLuanVoBot,
      clear: clearLuanVoBots,
      getMonsters: function () {
        var out = [];
        for (var i = 0; i < fieldMonsters.length; i++) {
          if (fieldMonsters[i] && fieldMonsters[i].luanVoBot) out.push(fieldMonsters[i]);
        }
        return out;
      }
    },
    getPlayer: function () { return player; },
    isDanLoBurning: isDanLoBurning,
    performContextAction: performContextAction,
    // Đợt P2A: móc thiền/thổ nạp cho UI + kiểm thử (không thêm nút HUD)
    thienTu: {
      isMeditating: isMeditating,
      getMeditation: function () {
        if (!meditation) return null;
        var ttMed = getThienTuAPI();
        var medRate = (ttMed && player) ? ttMed.tuRatePerMin(player, meditation.mapId, meditation.atLinhNhan) : null;
        var medMult = peakMeditateMult();
        return {
          mapId: meditation.mapId,
          landName: meditation.landName,
          atLinhNhan: meditation.atLinhNhan,
          risky: meditation.risky,
          seconds: (performance.now() - meditation.startedAt) / 1000,
          // Đợt ƯU TIÊN (sửa buff 2026-11-23): buff thiền khu phong có đang
          // áp không + tốc độ thổ nạp HIỆU DỤNG (đã nhân +25% nếu trong khu).
          peakBuff: medMult > 1,
          perMinEff: medRate ? medRate.perMin * medMult : 0,
          // Đợt ƯU TIÊN (sửa buff 2026-11-23): phần lẻ tu vi đang tích dở
          // (chưa đủ 1 điểm) — để kiểm thử đo tốc độ thật chính xác hơn.
          tuAccum: meditation.tuAccum || 0
        };
      },
      start: function () { return startMeditation(null); },
      stop: function (reason) { return stopMeditation(reason || 'manual'); },
      landRate: function (atLinhNhan) {
        var tt = getThienTuAPI();
        if (!tt || !player) return null;
        var atLN = (typeof atLinhNhan === 'boolean') ? atLinhNhan : !!(meditation && meditation.atLinhNhan);
        var r = tt.tuRatePerMin(player, currentMapId, atLN);
        // Đợt ƯU TIÊN (sửa buff 2026-11-23): tốc độ HIỆU DỤNG — đã nhân
        // +25% khi đang đứng trong khu phong của mình (số tạm, chờ Bui chốt).
        var mult = peakMeditateMult();
        r.perMin = r.perMin * mult;
        r.peakBuff = mult > 1;
        r.peakMult = mult;
        return r;
      },
      meridianList: function () {
        var tt = getThienTuAPI();
        return (tt && player) ? tt.meridianList(player) : [];
      },
      // Đọc lười: engine.js có thể được nạp trước thien-tu.js (test Node)
      CONST: (function () { var tt = getThienTuAPI(); return tt ? tt.P2A_CONST : null; })()
    },
    executeHarvestNode: executeHarvestNode,
    getActionContext: function () { return computeActionContext(); },
    startAutoQuestPath: startAutoQuestPath,
    toggleAutoQuestPath: toggleAutoQuestPath,
    cancelAutoPath: function () { cancelAutoPath(true); },
    // PLOTFIELD: dẫn đường tới đích tùy chọn + trạng thái ruộng Linh Điền.
    startAutoPathTo: startAutoPathTo,
    isNearLinhDienField: isNearLinhDienField,
    getLastLinhDienPlot: getLastLinhDienPlot,
    isAutoPathActive: function () { return autoPath.active; },
    hasQuestTarget: function () { return getQuestTargetInfo() !== null && getQuestTargetInfo().stepId !== 'done'; },
    travelToMap: travelToMap,
    cancelTravel: cancelTravel,
    planTravelRoute: planTravelRoute,
    getTravelState: function () { return travelState; },
    useItem: useItem,
    // Đợt M2: phần mở đầu — UI gọi qua các hàm này; getModauState để
    // kiểm thử/driver đọc trạng thái thật.
    modauShowBattleIntro: modauShowBattleIntro,
    modauBeginBattle: modauBeginBattle,
    modauGiveChickens: modauGiveChickens,
    modauPlaceTrap: modauPlaceTrap,
    applyModauUse: applyModauUse,
    modauUpgradeGiaVien: modauUpgradeGiaVien,
    modauRestAtTemple: modauRestAtTemple,
    modauToggleMeditate: modauToggleMeditate,
    modauStartSiege: modauStartSiege,
    getLinhNhiPosition: getLinhNhiPosition,
    modauTriggerBattle: modauTriggerBattle,
    getModauState: function () {
      var api = getMoDauAPI();
      return api && player ? api.ensureState(player) : null;
    },
    // Đợt N2: Linh Thú
    attemptTame: attemptTame,
    harmonyStrike: harmonyStrike,
    getTameState: getTameState,
    getHarmonyState: getHarmonyState,
    toggleRideQuick: toggleRideQuick,
    getMainPetAlive: getMainPetAlive,
    tryBreakthrough: tryBreakthrough,
    tryKimDanBreakthrough: tryKimDanBreakthrough,
    // Đợt ƯU TIÊN: thử chiêu nghi lễ chọn đường + móc kiểm thử phục kích.
    trialPathSkill: trialPathSkill,
    spawnTrucCoAmbush: spawnTrucCoAmbush,
    liveAmbushCount: liveAmbushCount,
    isInOwnPeakZone: isInOwnPeakZone,
    pathBlocksDamage: pathBlocksDamage,
    startTribulation: startTribulation,
    getTribulationState: getTribulationState,
    exchangePill: exchangePill,
    refineTrucCoDan: refineTrucCoDan,
    equipItem: equipItem,
    unequipItem: unequipItem,
    pathToPoint: pathToPoint,
    getUserZoom: getUserZoom,
    setUserZoom: setUserZoom,
    getCameraScale: getCameraScale,
    // ZOOM-PHONE: cần gậy kiểm tra để không khởi động giữa lúc đang pinch.
    isPinching: isPinching,
    setJoystickVector: setJoystickVector,
    triggerScreenShake: triggerScreenShake,
    triggerPathTo: triggerPathTo,
    handleWorldClick: handleWorldClick,
    getCurrentPath: function () { return currentPath; },
    getPendingInteraction: function () { return pendingInteraction; },
    isPlayerInNpcRange: isPlayerInNpcRange,
    triggerDialogue: triggerDialogue,
    getLastOpenedDialogue: function () { return lastOpenedDialogue; },
    // Đợt V1 chặng 0: khung cơ chế vùng dùng chung (zoneClock, vùng nguy hiểm,
    // telegraph vùng, cổng an toàn) — xem khối V1 ở đầu tệp.
    zone: {
      getClock: function () { return zoneClock; },
      setClock: function (c) { zoneClock = (typeof c === 'number' && isFinite(c)) ? c : 0; },
      tick: updateZoneClock,
      resetClock: function () { zoneClock = 0; },
      getHazards: getZoneHazardsForCurrentMap,
      pointInShape: zonePointInShape,
      hazardsAt: zoneHazardsAt,
      isPlayerInHazard: isPlayerInZoneHazard,
      queueTelegraph: queueZoneTelegraph,
      getTelegraphs: getZoneTelegraphs,
      SAFE_RADIUS: ZONE_SAFE_RADIUS,
      TELEGRAPH_MIN_DURATION: ZONE_TELEGRAPH_MIN_DURATION,
      checkSafety: function (safeRadius) {
        var holder = getMapDataHolder();
        if (holder && typeof holder.zoneCheckHazardsSafe === 'function') {
          return holder.zoneCheckHazardsSafe(mapData, safeRadius);
        }
        return { ok: true, hazardCount: 0, anchorCount: 0, safeRadius: safeRadius || ZONE_SAFE_RADIUS, violations: [] };
      }
    },
    // Đợt V1 chặng 1: cơ chế độc sương Rừng Độc (xem khối V1 chặng 1 ở đầu tệp).
    poison: {
      update: updatePoison,
      getStacks: function (pl) { return (pl && pl.v1 && pl.v1.poisonStacks) || 0; },
      isResistant: isPlayerPoisonResistant,
      isMonsterImmune: isMonsterImmuneToPoison,
      regenMultiplier: poisonRegenMultiplier,
      applyFlower: applyAntidoteFlower,
      getActiveFogHazard: getActivePoisonFogHazard,
      getActiveFogShape: getHazardActiveShape,
      getActiveFogIndex: getPoisonFogActiveIndex,
      getFogFx: getPoisonFogFx,
      resetTimers: function () { poisonTickTimer = 0; poisonDecayTimer = 0; poisonFogIndex = -1; },
      TICK_INTERVAL: POISON_TICK_INTERVAL,
      DMG_PER_STACK: POISON_DMG_PER_STACK,
      MAX_STACKS: POISON_MAX_STACKS,
      DECAY_INTERVAL: POISON_STACK_DECAY_INTERVAL,
      RESIST_DURATION: POISON_RESIST_DURATION,
      REGEN_SLOW_PER_STACK: POISON_REGEN_SLOW_PER_STACK
    },
    // Đợt V1 chặng 2: cơ chế băng Hồ Băng (xem khối V1 chặng 2 ở đầu tệp).
    ice: {
      update: updateIce,
      isOnIce: isPlayerOnIce,
      isPointOnIce: isPointOnIce,
      getSheet: getIceSheetHazard,
      getCrackTiles: getIceCrackTiles,
      getCrackState: getIceCrackState,
      crackStageOf: iceCrackStageOf,
      nearestShore: nearestShore,
      computeVelocity: computeSlideVelocity,
      getVelocity: function () { return { x: slideVel.x, y: slideVel.y }; },
      setVelocity: function (x, y) {
        slideVel.x = (typeof x === 'number' && isFinite(x)) ? x : 0;
        slideVel.y = (typeof y === 'number' && isFinite(y)) ? y : 0;
      },
      getSheetFx: getIceSheetFx,
      getCrackFx: getIceCrackFx,
      doFall: doIceFall,
      reset: function () {
        iceCrack = {};
        slideVel.x = 0;
        slideVel.y = 0;
        lastIceFallClock = -100;
        iceSlideSoundTimer = 0;
        iceMapId = null;
      },
      ACCEL: ICE_ACCEL,
      FRICTION: ICE_FRICTION,
      CRACK_STAGE1_SEC: ICE_CRACK_STAGE1_SEC,
      CRACK_STAGE2_SEC: ICE_CRACK_STAGE2_SEC,
      CRACK_BREAK_SEC: ICE_CRACK_BREAK_SEC,
      CRACK_REGEN_SEC: ICE_CRACK_REGEN_SEC,
      FALL_DMG: ICE_FALL_DMG,
      FALL_COOLDOWN_SEC: ICE_FALL_COOLDOWN_SEC,
      SLIDE_SOUND_INTERVAL: ICE_SLIDE_SOUND_INTERVAL
    },
    // MV1 (parent bổ sung): làm mượt di chuyển nhân vật trên đất thường.
    mv1: {
      computeVelocity: computeGroundVelocity,
      getVelocity: function () { return { x: groundVel.x, y: groundVel.y }; },
      setVelocity: function (x, y) {
        groundVel.x = (typeof x === 'number' && isFinite(x)) ? x : 0;
        groundVel.y = (typeof y === 'number' && isFinite(y)) ? y : 0;
      },
      reset: function () { groundVel.x = 0; groundVel.y = 0; },
      ACCEL: GROUND_ACCEL,
      FRICTION: GROUND_FRICTION,
      STOP: GROUND_STOP
    },
    // Đợt V1 chặng 3: cơ chế dung nham Mỏ Lửa (xem khối V1 chặng 3 ở đầu tệp).
    lava: {
      update: updateLava,
      getVents: getLavaVents,
      getVentFx: getLavaVentFx,
      phaseAt: lavaPhaseAt,
      cycleIndexAt: lavaCycleIndexAt,
      phaseNow: lavaPhaseNow,
      ventAtPlayer: lavaVentAtPlayer,
      reset: function () {
        lavaWarnCycle = -2;
        lavaHitCycle = -2;
        lavaMapId = null;
      },
      CYCLE_SEC: LAVA_CYCLE_SEC,
      BEAT_OFFSET: LAVA_BEAT_OFFSET,
      TELEGRAPH_SEC: LAVA_TELEGRAPH_SEC,
      ERUPTION_SEC: LAVA_ERUPTION_SEC,
      DAMAGE: LAVA_DAMAGE
    },
    // Đợt V1 chặng 4: bão cát + cát lún Hoang Mạc (xem khối V1 chặng 4 ở đầu tệp).
    sandstorm: {
      update: updateSandStorm,
      phaseAt: sandStormPhaseAt,
      cycleIndexAt: sandStormCycleIndexAt,
      phaseNow: sandStormPhaseNow,
      windSlowRatio: sandStormWindSlowRatio,
      getFx: getSandStormFx,
      reset: function () {
        clearSandStormFx();
        sandStormMapId = null;
        sandStormWarnCycle = -2;
        sandStormGustCycle = -2;
      },
      CYCLE_SEC: SAND_STORM_CYCLE_SEC,
      DURATION_SEC: SAND_STORM_DURATION_SEC,
      WARN_SEC: SAND_STORM_WARN_SEC,
      VISIBILITY_ALPHA: SAND_STORM_VISIBILITY_ALPHA,
      SLOW_RATIO: SAND_STORM_SLOW_RATIO
    },
    quicksand: {
      update: updateQuicksand,
      getCells: getQuicksandCells,
      cellAtPlayer: quicksandCellAtPlayer,
      getSlow: function () { return quicksandSlow; },
      getCellId: function () { return quicksandCellId; },
      getPlayerSlowRatio: function () { return playerSlowRatio; },
      getPlayerSlowTimer: function () { return playerSlowTimer; },
      getFx: getQuicksandFx,
      reset: function () {
        restoreQuicksandSlow();
        quicksandSlow = 0;
        quicksandCellId = null;
        quicksandMapId = null;
      },
      SLOW_PER_SEC: CAT_LUN_SLOW_PER_SEC,
      SLOW_MAX: CAT_LUN_SLOW_MAX,
      RECOVER_PER_SEC: CAT_LUN_RECOVER_PER_SEC
    },
    // Đợt V1 chặng 5: kiếm vũ + kiếm khí quét Kiếm Trủng
    swordRain: {
      update: updateSwordRain,
      phaseAt: swordRainPhaseAt,
      cycleIndexAt: swordRainCycleIndexAt,
      phaseNow: swordRainPhaseNow,
      getActiveTelegraphs: function () { return swordRainActiveTelegraphs; },
      reset: resetSwordRain,
      CYCLE_SEC: SWORD_RAIN_CYCLE_SEC,
      DURATION_SEC: SWORD_RAIN_DURATION_SEC,
      WARN_SEC: SWORD_RAIN_WARN_SEC,
      INTERVAL_SEC: SWORD_RAIN_INTERVAL_SEC,
      DAMAGE: SWORD_RAIN_DAMAGE,
      RADIUS: SWORD_RAIN_RADIUS
    },
    swordSweep: {
      update: updateSwordSweep,
      phaseAt: swordSweepPhaseAt,
      cycleIndexAt: swordSweepCycleIndexAt,
      phaseNow: swordSweepPhaseNow,
      getLanes: getSwordSweepLanes,
      isPlayerInLane: isPlayerInSwordSweepLane,
      reset: resetSwordSweep,
      CYCLE_SEC: SWORD_SWEEP_CYCLE_SEC,
      WARN_SEC: SWORD_SWEEP_WARN_SEC,
      DURATION_SEC: SWORD_SWEEP_DURATION_SEC,
      DAMAGE: SWORD_SWEEP_DAMAGE
    },
    // HERB-CODE: helper hiển thị linh dược (để test Node)
    herb: {
      loadManifest: loadHerbManifestSync,
      getSpriteInfo: getHerbSpriteInfo,
      drawSprite: drawHerbSprite,
      stageForProgress: herbStageForProgress,
      drawGardenPlot: drawGardenPlot,
      drawWildHerb: drawWildHerb,
      // CHỈ DÙNG CHO TEST NODE — game không gọi các hàm dưới đây.
      _setRenderContext: function (c) { ctx = c; },
      _assets: function () { return assets; },
      _progressOf: herbProgressOf,
      _readyTimes: function () { return harvestReadyTimes; },
      MANIFEST_PATH: 'assets/art/herb/herb-manifest.json'
    },
    setCurrentMap: function (mapId) {
      currentMapId = mapId;
      zoneClock = 0; // Đợt V1 chặng 0: đổi map -> đồng hồ nhịp vùng chạy lại từ đầu
      var holder = (typeof window !== 'undefined' && window.GameMapData) ? window.GameMapData : (typeof require !== 'undefined' ? require('./mapdata.js') : null);
      if (holder && holder.maps && holder.maps[mapId]) {
        mapData = holder.maps[mapId];
      } else if (holder && holder.getMap) {
        mapData = holder.getMap(mapId);
      }
    },
    // Đợt V1 chặng 7: việc mở vùng theo hồ sơ 01
    zoneQuests: (typeof window !== 'undefined' && window.GameZoneQuests)
      ? window.GameZoneQuests
      : (typeof global !== 'undefined' && global.GameZoneQuests ? global.GameZoneQuests : (typeof require !== 'undefined' ? (function () { try { return require('./zonequests.js'); } catch (e) { return null; } })() : null))
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = EngineAPI;
  }
  if (typeof global !== 'undefined') {
    global.GameEngine = EngineAPI;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
