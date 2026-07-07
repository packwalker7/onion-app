// ===== Firebase 설정 =====
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {
  getFirestore, doc, getDoc, setDoc, collection,
  getDocs, deleteDoc, writeBatch
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import {
  getAuth, signInWithPopup, GoogleAuthProvider,
  onAuthStateChanged, signOut
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';

const firebaseConfig = {
  apiKey: "AIzaSyCnZHPPBuCzdCZETpx5uB4q83tZYh6Ar_s",
  authDomain: "onion-sales-2b466.firebaseapp.com",
  projectId: "onion-sales-2b466",
  storageBucket: "onion-sales-2b466.firebasestorage.app",
  messagingSenderId: "125063724082",
  appId: "1:125063724082:web:71632fa0cd417c495a902b"
};

const fbApp  = initializeApp(firebaseConfig);
const db     = getFirestore(fbApp);
const auth   = getAuth(fbApp);
const gProvider = new GoogleAuthProvider();

// ===== 컬러 팔레트 =====
const COLORS = [
  {dot:'#639922',bg:'#EAF3DE',tc:'#27500A',ch:'#639922'},
  {dot:'#378ADD',bg:'#E6F1FB',tc:'#0C447C',ch:'#378ADD'},
  {dot:'#BA7517',bg:'#FAEEDA',tc:'#633806',ch:'#BA7517'},
  {dot:'#D4537E',bg:'#FBEAF0',tc:'#72243E',ch:'#D4537E'},
  {dot:'#1D9E75',bg:'#E1F5EE',tc:'#085041',ch:'#1D9E75'},
  {dot:'#7F77DD',bg:'#EEEDFE',tc:'#3C3489',ch:'#7F77DD'},
  {dot:'#888780',bg:'#F1EFE8',tc:'#444441',ch:'#888780'},
  {dot:'#E24B4A',bg:'#FCEBEB',tc:'#791F1F',ch:'#E24B4A'},
];

// ===== 앱 데이터 =====
let items    = [];
let partners = [];
let orders   = {};
let prices   = {};
let memos    = {};

// ===== UI 상태 =====
const state = {};
let activeItem      = 0;
let isDirty         = false;
let autoLogoutTimer = null;
let autoLogoutMins  = 0; // 0 = 비활성
const undoStack   = [];  // 되돌리기 스택 (최대 20회)
const UNDO_LIMIT  = 20;
let qOrder        = [];
let todayP        = {};
let mChart        = null;
let debounceTimer = null;
let nextItemId    = 1;
let currentUser   = null;

// ===== 유틸 =====
const today   = () => new Date().toISOString().slice(0,10);
const msStart = () => { const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`; };
const fmt     = n  => Number(n).toLocaleString('ko-KR');
// ★ 단가 입력칸(콤마 표시)용 헬퍼 - input value에 넣을 때 쓰는 콤마 포함 문자열
const fmtInput = n => (n && Number(n) > 0) ? Number(n).toLocaleString('ko-KR') : '';
// input에 입력된 값(콤마 포함 가능)에서 콤마를 제거하고 숫자만 추출
const digitsOnly = v => String(v||'').replace(/[^0-9]/g,'');
const fmtS    = n  => { if(n>=1e8)return(n/1e8).toFixed(1).replace(/\.0$/,'')+'억'; if(n>=1e4)return Math.round(n/1e4)+'만'; return fmt(n); };
const colorOf = id => { const i=items.findIndex(x=>x.id===id)%COLORS.length; return i>=0?COLORS[i]:COLORS[0]; };
// 정산/통계/검색/세금계산서 등 "저장된 과거 기록"을 보여줄 때 쓰는 표시용 이름.
// 품목이 비활성화되어도 이름은 절대 사라지지 않고 (비활성) 표시만 덧붙는다.
const itemDisplayName = (itemId, fallbackName) => {
  const it = items.find(x=>x.id===itemId);
  const nm = it ? it.name : (fallbackName || '(품목 삭제됨)');
  return (it && it.active===false) ? `${nm} <span style="font-size:9px;opacity:.6;">(비활성)</span>` : nm;
};
const activeItems = () => items.filter(x => x.active !== false);
const getP    = id => todayP[id] || 0;
// ★ 데이터 보존 구조: 저장된(복원된) 주문 행은 savedPrice를 우선 사용해 오늘 단가 패널이나
//   품목 설정이 바뀌어도 과거 저장값이 흔들리지 않도록 한다.
const lineP   = (pi,li) => {
  const s=state[pi]?.[li]; if(!s||!s.itemId) return 0;
  if (s.customPrice!==null) return s.customPrice;
  if (s.savedPrice!=null)   return s.savedPrice;
  return getP(s.itemId);
};
const lineDisc= (pi,li) => {
  const s=state[pi]?.[li]; if(!s||!s.itemId) return false;
  // 복원된 행이고 아직 사용자가 단가를 직접 수정하지 않았다면, 저장 당시 할인 여부를 그대로 표시
  if (s.restored && s.customPrice===null) return !!s.savedDiscount;
  if (s.customPrice===null) return false;
  const ref = s.savedPrice!=null ? s.savedPrice : getP(s.itemId);
  return s.customPrice!==ref;
};
const prevMonth = () => {
  const d=new Date(),y=d.getFullYear(),m=d.getMonth();
  const pm=m===0?11:m-1, py=m===0?y-1:y;
  const last=new Date(py,pm+1,0).getDate();
  return { from:`${py}-${String(pm+1).padStart(2,'0')}-01`, to:`${py}-${String(pm+1).padStart(2,'0')}-${String(last).padStart(2,'0')}` };
};

// ===== 동기화 상태 =====
function setSyncStatus(status, msg) {
  const dot = document.getElementById('sync-dot');
  const txt = document.getElementById('sync-txt');
  if (!dot||!txt) return;
  dot.className = 'sync-dot ' + status;
  txt.textContent = msg;
}

// ===== 로그인 UI =====
function showLoginScreen() {
  document.getElementById('login-screen').style.display = 'flex';
  document.getElementById('app-screen').style.display  = 'none';
}
function showAppScreen() {
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('app-screen').style.display   = 'flex';
}

window.loginWithGoogle = async function() {
  try {
    document.getElementById('login-btn').textContent = '로그인 중...';
    await signInWithPopup(auth, gProvider);
  } catch(e) {
    document.getElementById('login-btn').textContent = '구글로 로그인';
    if (e.code !== 'auth/popup-closed-by-user') {
      alert('로그인 오류: ' + e.message);
    }
  }
};


// ===== 자동 로그아웃 =====
function startAutoLogout(mins) {
  if (autoLogoutTimer) clearInterval(autoLogoutTimer);
  autoLogoutMins = mins;
  if (mins <= 0) { autoLogoutTimer = null; return; }
  // 로그인 시각 저장
  if (!localStorage.getItem('onion_login_time')) {
    localStorage.setItem('onion_login_time', Date.now().toString());
  }
  // 1분마다 경과 시간 체크 (백그라운드 복귀 시에도 작동)
  autoLogoutTimer = setInterval(async () => {
    const loginTime = parseInt(localStorage.getItem('onion_login_time') || '0');
    const elapsed = (Date.now() - loginTime) / (1000 * 60); // 분
    if (elapsed >= mins) {
      clearInterval(autoLogoutTimer);
      localStorage.removeItem('onion_login_time');
      alert(`자동 로그아웃: ${mins}분이 경과했습니다.`);
      await signOut(auth);
    }
  }, 60 * 1000); // 1분마다 체크
}
window.setAutoLogout = function(mins) {
  autoLogoutMins = parseInt(mins) || 0;
  localStorage.setItem('onion_auto_logout', autoLogoutMins);
  // 새 설정 시 로그인 시각 리셋
  if (autoLogoutMins > 0) {
    localStorage.setItem('onion_login_time', Date.now().toString());
  } else {
    localStorage.removeItem('onion_login_time');
  }
  startAutoLogout(autoLogoutMins);
  const lbl = document.getElementById('auto-logout-lbl');
  if (lbl) lbl.textContent = autoLogoutMins > 0 ? `${autoLogoutMins}분 후 자동 로그아웃` : '자동 로그아웃 꺼짐';
};

window.logout = async function() {
  if (!confirm('로그아웃 하시겠습니까?')) return;
  await signOut(auth);
};

// ===== Firebase 읽기 =====
async function loadFromCloud() {
  try {
    setSyncStatus('ing', '클라우드에서 로딩 중...');

    const [itemsDoc, partnersDoc, ordersSnap, pricesSnap, memosSnap] = await Promise.all([
      getDoc(doc(db, 'config', 'items')),
      getDoc(doc(db, 'config', 'partners')),
      getDocs(collection(db, 'orders')),
      getDocs(collection(db, 'prices')),
      getDocs(collection(db, 'memos')),
    ]);

    if (itemsDoc.exists())    { items    = itemsDoc.data().list    || []; nextItemId = Math.max(...items.map(x=>x.id),0)+1; }
    if (partnersDoc.exists()) { partners = partnersDoc.data().list || []; }

    orders = {}; ordersSnap.forEach(d => { orders[d.id] = d.data().rows || []; });
    prices = {}; pricesSnap.forEach(d => { prices[d.id] = d.data().map  || {}; });
    memos  = {}; memosSnap.forEach(d  => { memos[d.id]  = d.data().content || ''; });

    setSyncStatus('ok', '클라우드 연결됨');
    updateLastSyncTime();
    return true; // ★ 호출자(manualSync, initApp)가 성공 여부를 판단할 수 있도록 반환
  } catch(e) {
    setSyncStatus('err', '연결 오류');
    console.error('Cloud load error:', e);
    return false;
  }
}

function updateLastSyncTime() {
  const el = document.getElementById('last-sync-txt');
  if (el) el.textContent = '마지막 동기화: ' + new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
}

// ===== Firebase 쓰기 (디바운스 1.5초) =====
// ★ 큐 방식 저장 예약: 서로 다른 scheduleSync() 호출이 서로를 취소하지 않는다.
//   (기존에는 단일 debounceTimer만 써서, 짧은 시간 안에 여러 저장이 예약되면
//    나중 예약이 앞의 예약을 clearTimeout으로 취소해버려 일부 저장이 유실될 위험이 있었음)
let pendingSyncTasks = [];
function scheduleSync(fn) {
  pendingSyncTasks.push(fn);
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(flushSyncQueue, 1500);
}
async function flushSyncQueue() {
  const tasks = pendingSyncTasks.splice(0);
  if (!tasks.length) return true;
  setSyncStatus('ing', '저장 중...');
  try {
    for (const task of tasks) {
      await task(); // 들어온 순서대로 실행 - 같은 문서를 여러 번 저장해도 마지막 값이 최종 반영됨
    }
    setSyncStatus('ok', '저장 완료 ✓');
    updateLastSyncTime();
    return true;
  } catch(e) {
    setSyncStatus('err', '저장 실패');
    console.error('Cloud save error:', e);
    return false; // ★ 실패 여부를 호출자(manualSync 등)가 판단할 수 있도록 반환
  }
}

const saveItems    = () => setDoc(doc(db,'config','items'),   {list:items});
const savePartners = () => setDoc(doc(db,'config','partners'),{list:partners});
const saveOrders_c = (date,rows) => rows.length>0
  ? setDoc(doc(db,'orders',date),  {rows,updatedAt:new Date().toISOString()})
  : deleteDoc(doc(db,'orders',date));
const savePrices_c = (date,map)  => Object.keys(map).length>0
  ? setDoc(doc(db,'prices',date),  {map,updatedAt:new Date().toISOString()})
  : deleteDoc(doc(db,'prices',date));
const saveMemo_c   = (date,text) => text
  ? setDoc(doc(db,'memos',date),   {content:text,updatedAt:new Date().toISOString()})
  : deleteDoc(doc(db,'memos',date));

// ===== 앱 초기화 =====
async function initApp(user) {
  currentUser = user;

  // 기본 데이터
  if (items.length === 0) {
    items = [
      {id:1,name:'12키로 6줄',active:true},{id:2,name:'12키로 7줄',active:true},
      {id:3,name:'12키로 짱아지',active:true},{id:4,name:'15키로 특대',active:true},
      {id:5,name:'15키로 특',active:true},{id:6,name:'15키로 상',active:true},
      {id:7,name:'15키로 중',active:true},
    ];
  }
  if (partners.length === 0) {
    partners = [
      '7000','1482','6427','7777','8888','0595','6694','9199','1399','5309',
      '0801','8000','7854','3198','8262','7441','2947','5076','0265','5633',
      '3124','1073','2262','3335','2331','2783','6418','4994','4501','4061',
      '1334','0768','6587','6007'
    ];
  }

  // ★ 클라우드 로드 실패 시 기본값(하드코드된 품목/거래처)으로 앱이 조용히 열리면
  //   사용자가 실제 데이터인 줄 착각하고 주문을 입력/저장할 위험이 있다.
  //   따라서 실패하면 앱 진입 자체를 중단하고, 재시도할 수 있도록 로그인 화면으로 되돌린다.
  const loaded = await loadFromCloud();
  if (!loaded) {
    document.getElementById('loading').style.display = 'none';
    alert('클라우드 데이터를 불러오지 못했습니다.\n인터넷 연결을 확인한 뒤 다시 로그인해주세요.');
    showLoginScreen();
    return;
  }

  nextItemId = Math.max(...items.map(x=>x.id),0) + 1;
  partners.forEach((_,i) => { state[i] = [{itemId:0,customPrice:null,qty:0}]; });

  const d = today();
  // ★ 주문 화면 기본 날짜는 오늘이 아니라 +1일(내일)로 띄운다.
  //   오늘 받는 주문이 내일 상차되는 업무 흐름에 맞춘 것.
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const dNext = tomorrow.toISOString().slice(0,10);

  document.getElementById('order-date').value = dNext;
  document.getElementById('sf').value  = msStart();
  document.getElementById('st').value  = d;
  document.getElementById('sef').value = msStart();
  document.getElementById('set').value = d;

  // 자동 로그아웃 설정 복원
  const savedLogout = parseInt(localStorage.getItem('onion_auto_logout')) || 0;
  if (savedLogout > 0) startAutoLogout(savedLogout);
  const alEl = document.getElementById('auto-logout-sel');
  if (alEl) alEl.value = savedLogout;
  const lbl = document.getElementById('auto-logout-lbl');
  if (lbl) lbl.textContent = savedLogout > 0 ? `${savedLogout}분 후 자동 로그아웃` : '자동 로그아웃 꺼짐';

  // 폰트 크기 복원
  tableFontScale = parseInt(localStorage.getItem('onion_font_scale')) || 100;
  applyFontScale();

  // 사용자 이름 표시
  const nameEl = document.getElementById('user-name');
  if (nameEl) nameEl.textContent = user.displayName || user.email;

  loadDay(dNext);
  fillSettleSel();
  fillDiscPartnerSel();
  fillOrderSearchSelects();
  fillPriceSearchSelect();
  renderItemSettings();
  renderPartnerSettings();

  document.getElementById('order-date').addEventListener('change', function() {
    if (isDirty && !confirm('저장되지 않은 주문이 있습니다.\n날짜를 변경할까요?')) {
      this.value = today(); return;
    }
    loadDay(this.value);
  });

  // 앱 숨김/종료 시 자동저장
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && isDirty) saveOrder();
  });
  // 페이지 언로드 시 동기 저장 시도
  window.addEventListener('pagehide', () => { if(isDirty) saveOrder(); });

  document.getElementById('loading').style.display = 'none';
  showAppScreen();
}

function loadDay(date) {
  todayP = Object.assign({}, prices[date] || {});

  // state 초기화
  partners.forEach((_,i) => { state[i] = [{itemId:0,customPrice:null,qty:0}]; });

  // ★ Firebase에서 불러온 주문 데이터를 state에 복원
  //   savedPrice/savedItemName/savedDiscount를 함께 저장해서, 이후 오늘의 단가가 바뀌거나
  //   품목이 비활성화되어도 저장된 주문 행의 품목명/단가/금액이 절대 변하지 않도록 한다.
  const savedRows = orders[date] || [];
  if (savedRows.length > 0) {
    savedRows.forEach(row => {
      const pi = partners.indexOf(row.partner);
      if (pi < 0) return;
      // 해당 거래처의 첫 번째 빈 슬롯 또는 새 슬롯에 추가
      const emptyIdx = state[pi].findIndex(s => !s.itemId);
      const entry = {
        itemId: row.itemId,
        itemName: row.itemName,        // 저장 당시 품목명 (품목이 나중에 바뀌어도 보존)
        savedPrice: row.price,          // 저장 당시 실제 판매단가 (금액 계산 기준)
        savedDiscount: !!row.discount,  // 저장 당시 할인 여부
        customPrice: null,              // 사용자가 이 화면에서 직접 단가를 수정하기 전까지는 null
        restored: true,                 // "복원된 행" 표시 - 오늘 단가 패널 변경의 영향을 받지 않게 함
        qty: row.qty
      };
      if (emptyIdx >= 0) {
        state[pi][emptyIdx] = entry;
      } else {
        state[pi].push(entry);
      }
    });
  }

  renderPriceGrid();
  renderItemTabs();
  renderTable();
  loadMemo(date);
  document.getElementById('psaved').style.display = prices[date] ? 'inline' : 'none';
  isDirty = false;
}

// ===== 인증 상태 감지 (앱 진입점) =====
window.addEventListener('DOMContentLoaded', () => {
  onAuthStateChanged(auth, user => {
    if (user) {
      // 앱 열 때 즉시 자동 로그아웃 시간 체크
      const savedMins = parseInt(localStorage.getItem('onion_auto_logout')) || 0;
      const loginTime = parseInt(localStorage.getItem('onion_login_time') || '0');
      if (savedMins > 0 && loginTime > 0) {
        const elapsed = (Date.now() - loginTime) / (1000 * 60);
        if (elapsed >= savedMins) {
          localStorage.removeItem('onion_login_time');
          signOut(auth);
          return;
        }
      }
      showAppScreen();
      initApp(user);
    } else {
      document.getElementById('loading').style.display = 'none';
      showLoginScreen();
    }
  });

  window.addEventListener('beforeunload', () => { if(isDirty) saveOrder(); });
});

// ===== 탭 전환 =====
window.switchPane = function(name, btn) {
  document.querySelectorAll('.pane').forEach(p => p.classList.remove('on'));
  document.querySelectorAll('.nbtn').forEach(b => b.classList.remove('on'));
  document.getElementById('pane-' + name).classList.add('on');
  btn.classList.add('on');
  document.getElementById('fab').style.display = name === 'order' ? 'flex' : 'none';
  if (name === 'settings') { renderItemSettings(); renderPartnerSettings(); }
  // 검색 탭 진입 시 이전 결과 초기화
  if (name === 'memo') {
    clearMemoSearch();
    clearDiscSearch();
    if (typeof clearOrderSearch === 'function') clearOrderSearch();
    if (typeof clearPriceSearch === 'function') clearPriceSearch();
    fillOrderSearchSelects();
    fillPriceSearchSelect();
  }
};

// ===== 단가 그리드 =====
function renderPriceGrid() {
  const grid = document.getElementById('pgrid');
  grid.innerHTML = '';
  activeItems().forEach(it => {
    const c = colorOf(it.id);
    const p = todayP[it.id] || '';
    const div = document.createElement('div');
    div.className = 'pitem';
    div.innerHTML = `
      <label class="plabel" style="background:${c.bg};color:${c.tc};">
        <span class="ds" style="background:${c.dot};flex-shrink:0;"></span>
        <span class="pn">${it.name}</span>
      </label>
      <input class="pinput" type="text" data-id="${it.id}" value="${fmtInput(p)}"
        placeholder="단가 입력" inputmode="numeric"
        oninput="onPriceIn(this)" onblur="saveTodayP()">`;
    grid.appendChild(div);
  });
}

window.onPriceIn = function(inp) {
  const id  = parseInt(inp.dataset.id);
  // ★ 콤마가 섞여 들어와도 숫자만 추출 → 값 계산은 숫자로, 화면 표시는 콤마 포함으로
  const digits = digitsOnly(inp.value);
  const val = digits ? parseInt(digits) : 0;
  inp.value = fmtInput(val); // 입력하는 동안 실시간으로 천단위 콤마 표시
  if (val > 0) todayP[id] = val; else delete todayP[id];
  partners.forEach((_,pi) => {
    (state[pi]||[]).forEach((s,li) => {
      if (s.itemId !== id) return;
      // 사용자가 이 행의 단가를 직접 수정한 경우(할인 등 개별 조정)는 절대 건드리지 않는다.
      if (s.customPrice !== null) return;
      // 저장 당시 할인이었던 행도 오늘의 정상 단가 변경을 따라가면 안 된다.
      if (s.savedDiscount === true) return;

      // ★ 여기까지 왔으면 "정상 단가 행"이다. 복원된 행이라면 savedPrice도 오늘 입력한
      //   새 정상가로 함께 갱신해야 lineP()가 최신값을 반영한다.
      if (s.restored || s.savedPrice != null) {
        if (val > 0) { s.savedPrice = val; s.savedDiscount = false; }
        else { delete s.savedPrice; s.savedDiscount = false; }
      }

      const p2 = lineP(pi,li), amt = s.qty > 0 ? s.qty * p2 : 0;
      const pe = document.querySelector(`.pricinp[data-pi="${pi}"][data-li="${li}"]`);
      const ae = document.getElementById(`ac-${pi}-${li}`);
      if (pe) pe.value = fmtInput(p2);
      if (ae) { ae.textContent = amt > 0 ? fmt(amt) : '—'; ae.style.color = amt > 0 ? 'var(--t1)' : 'var(--t3)'; }
    });
  });
  isDirty = true;
  updateSummary();
  updateProgress();
};

window.saveTodayP = function() {
  const date = document.getElementById('order-date').value;
  // ★ todayP를 그 날짜의 단가 "전체"로 취급한다. 기존 prices[date]와 merge하면
  //   방금 지운 단가가 되살아나는 버그가 생기므로 완전히 대체(replace)해야 한다.
  const priceMap = { ...todayP };

  if (Object.keys(priceMap).length > 0) {
    prices[date] = priceMap;
    document.getElementById('psaved').style.display = 'inline';
  } else {
    // 마지막 단가까지 지운 경우 - 메모리와 Firestore 문서 모두 삭제되어야 한다.
    delete prices[date];
    document.getElementById('psaved').style.display = 'none';
  }

  scheduleSync(() => savePrices_c(date, priceMap));
};

// ===== 품목 탭 =====
function renderItemTabs() {
  const wrap = document.getElementById('itabs');
  wrap.innerHTML = '';
  const all = document.createElement('span');
  all.className = 'itab' + (activeItem === 0 ? ' on' : '');
  all.style.color = 'var(--t2)';
  all.textContent = '전체';
  all.onclick = () => { activeItem = 0; renderItemTabs(); };
  wrap.appendChild(all);
  activeItems().forEach(it => {
    const c = colorOf(it.id);
    const btn = document.createElement('span');
    btn.className = 'itab' + (activeItem === it.id ? ' on' : '');
    btn.style.color = c.tc;
    if (activeItem === it.id) btn.style.background = c.bg;
    btn.innerHTML = `<span class="ds" style="background:${c.dot};display:inline-block;margin-right:3px;"></span>${it.name}`;
    btn.onclick = () => { activeItem = it.id; renderItemTabs(); };
    wrap.appendChild(btn);
  });
}


// ===== 되돌리기 =====
function saveUndoSnapshot() {
  const snapshot = partners.map((_,pi) =>
    (state[pi]||[]).map(s => ({...s}))
  );
  undoStack.push(JSON.stringify(snapshot));
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  updateUndoBtn();
}
function updateUndoBtn() {
  const btn = document.getElementById('undo-btn');
  if (!btn) return;
  btn.disabled = undoStack.length === 0;
  btn.style.opacity = undoStack.length === 0 ? '0.4' : '1';
  btn.title = `되돌리기 (${undoStack.length}회 가능)`;
  btn.textContent = undoStack.length > 0 ? `↩${undoStack.length}` : '↩';
}
window.undoAction = function() {
  if (!undoStack.length) return;
  const snapshot = JSON.parse(undoStack.pop());
  snapshot.forEach((lines, pi) => { state[pi] = lines; });
  isDirty = true;
  renderTable();
  updateUndoBtn();
};

// ===== 주문 테이블 =====
function makeBadge(it) {
  const c = colorOf(it.id);
  const inactiveMark = it.active===false ? ' <span style="font-size:9px;opacity:0.6;">(종료)</span>' : '';
  return `<span class="ibadge" style="background:${c.bg};color:${c.tc};"><span class="ds" style="background:${c.dot};"></span>${it.name}${inactiveMark}</span>`;
}

function renderTable() {
  const tb = document.getElementById('tbody');
  tb.innerHTML = ''; qOrder = [];
  partners.forEach((name, pi) => {
    if (!state[pi]||!state[pi].length) state[pi]=[{itemId:0,customPrice:null,qty:0}];
    const lines=state[pi]; const tl=lines.length;
    lines.forEach((s,li) => {
      const it   = s.itemId ? items.find(x=>x.id===s.itemId) : null;
      const c    = it ? colorOf(it.id) : null;
      const p    = lineP(pi,li);
      const disc = lineDisc(pi,li);
      // it이 없어도(정상적으로는 발생하지 않음) 저장된 itemName이 있으면 금액은 그대로 계산
      const amt  = (it || s.itemName) && s.qty > 0 ? s.qty * p : 0;
      const isM  = li===0; const isL=li===tl-1;
      const tr   = document.createElement('tr');
      if      (isM&&tl===1) tr.className='solo';
      else if (isM)          tr.className='mrow';
      else if (isL)          tr.className='lsub srow';
      else                   tr.className='srow';
      if (disc) tr.style.background='#FCEBEB22';
      else if (it&&c) tr.style.background=c.bg+'33';

      const itemCell = isM
        ? (it ? makeBadge(it) : (s.itemName ? `<span class="ibadge" style="background:#eee;color:#666;">${s.itemName} <span style="font-size:9px;opacity:.6;">(삭제됨)</span></span>` : `<span style="color:var(--t3);font-size:10px;">-</span>`))
        : `<select class="sssel" data-pi="${pi}" data-li="${li}" onchange="onSubSel(this)">
             <option value="0">선택</option>
             ${activeItems().map(x=>`<option value="${x.id}" ${x.id===s.itemId?'selected':''}>${x.name}</option>`).join('')}
             ${items.filter(x=>x.active===false&&x.id===s.itemId).map(x=>`<option value="${x.id}" selected>${x.name} (종료)</option>`).join('')}
           </select>`;

      tr.innerHTML = `
        <td style="font-family:monospace;font-size:11px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${isM?name:''}</td>
        <td style="overflow:hidden;">${itemCell}</td>
        <td class="r">
          ${disc?'<span class="dtag">할인</span>':''}
          <input class="pricinp" type="text" data-pi="${pi}" data-li="${li}"
            value="${s.itemId&&p?fmtInput(p):''}" placeholder="-" ${!s.itemId?'disabled':''}
            oninput="liveFormatPrice(this)" onchange="onPriceChange(this)" inputmode="numeric" style="font-size:10px;">
        </td>
        <td class="r"><input class="qinp" type="number" data-pi="${pi}" data-li="${li}"
          value="${s.qty>0?s.qty:''}" placeholder="0" min="0" inputmode="numeric"
          oninput="onQty(this)" onblur="fixQty(this)" onkeydown="onQtyKey(event,this)" style="font-size:11px;"></td>
        <td class="r acell" id="ac-${pi}-${li}"
          style="color:${amt>0?'var(--t1)':'var(--t3)'};">${amt>0?fmt(amt):'—'}</td>
        <td style="text-align:center;vertical-align:middle;white-space:nowrap;">
          <div style="display:flex;flex-direction:column;align-items:center;gap:2px;">
            ${isL?`<button class="abtn" onclick="addLine(${pi})" title="품목 추가">＋</button>`:'<span style="width:18px;"></span>'}
            ${li>0?`<button class="dbtn" onclick="delLine(${pi},${li})" title="이 행 삭제">✕</button>`:''}
          </div>
        </td>`;
      tb.appendChild(tr);
      if (isM) qOrder.push({pi});
    });
  });
  updateSummary();
  updateProgress();
}

window.onQtyKey = function(e, inp) {
  if (e.key !== 'Enter') return;
  e.preventDefault(); fixQty(inp);
  const pi  = parseInt(inp.dataset.pi);
  const idx = qOrder.findIndex(o=>o.pi===pi);
  if (idx>=0&&idx<qOrder.length-1) {
    const nxt = document.querySelector(`.qinp[data-pi="${qOrder[idx+1].pi}"][data-li="0"]`);
    if (nxt) { nxt.focus(); nxt.select(); }
  }
};

window.onQty = function(inp) {
  const pi=parseInt(inp.dataset.pi), li=parseInt(inp.dataset.li), qty=parseInt(inp.value)||0;
  if (!state[pi]) state[pi]=[{itemId:0,customPrice:null,qty:0}];
  const s = state[pi][li];
  if (li===0&&qty>0&&!s.itemId) {
    s.itemId = activeItem || activeItems()[0]?.id || 1; s.customPrice = null;
    const it=items.find(x=>x.id===s.itemId), c=it?colorOf(it.id):null;
    const tr=inp.closest('tr');
    tr.querySelectorAll('td')[1].innerHTML = it ? makeBadge(it) : '';
    const pe=tr.querySelector('.pricinp'), p2=getP(s.itemId);
    if (pe) {
      pe.value=fmtInput(p2); pe.disabled=false;
      pe.parentNode.querySelectorAll('.dtag').forEach(t=>t.remove()); // 할인태그 제거
    }
    tr.style.background = c ? c.bg+'33' : '';
  }
  if (li===0&&qty===0&&s.itemId) {
    s.itemId=0; s.customPrice=null;
    delete s.savedPrice; delete s.savedDiscount; delete s.itemName; s.restored=false;
    const tr=inp.closest('tr');
    tr.querySelectorAll('td')[1].innerHTML=`<span style="color:var(--t3);font-size:10px;">-</span>`;
    const pe=tr.querySelector('.pricinp');
    if (pe) {
      pe.value=''; pe.disabled=true;
      pe.parentNode.querySelectorAll('.dtag').forEach(t=>t.remove()); // 할인태그 제거
    }
    tr.style.background='';
  }
  s.qty=qty; isDirty=true;
  const p2=lineP(pi,li), amt=qty>0&&s.itemId?qty*p2:0;
  const ae=document.getElementById(`ac-${pi}-${li}`);
  if (ae) { ae.textContent=amt>0?fmt(amt):'—'; ae.style.color=amt>0?'var(--t1)':'var(--t3)'; }
  updateSummary(); updateProgress();
};

window.fixQty = function(inp) { const v=parseInt(inp.value)||0; inp.value=v>0?v:''; };

window.onSubSel = function(sel) {
  const pi=parseInt(sel.dataset.pi), li=parseInt(sel.dataset.li);
  const s = state[pi][li];
  s.itemId=parseInt(sel.value)||0; s.customPrice=null;
  // 품목을 새로 선택하면 이전에 복원되어 있던 저장값 참조는 더 이상 의미가 없으므로 해제
  delete s.savedPrice; delete s.savedDiscount; delete s.itemName; s.restored=false;
  isDirty=true; renderTable();
  if (state[pi][li].itemId) setTimeout(()=>{
    const q=document.querySelector(`.qinp[data-pi="${pi}"][data-li="${li}"]`);
    if (q){q.focus();q.select();}
  },30);
};

// ★ 개별 단가 입력칸(pricinp)에서 타이핑하는 동안 실시간으로 천단위 콤마를 표시만 해주는 함수.
//   실제 값 계산/저장 로직은 onchange 시 onPriceChange()에서 처리한다.
window.liveFormatPrice = function(inp) {
  const digits = digitsOnly(inp.value);
  inp.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
};

window.onPriceChange = function(inp) {
  const pi=parseInt(inp.dataset.pi), li=parseInt(inp.dataset.li);
  const val = digitsOnly(inp.value) ? parseInt(digitsOnly(inp.value)) : 0; // 콤마 제거 후 파싱
  inp.value = fmtInput(val); // 최종 값도 콤마 포함으로 표시
  if (!state[pi]) return;
  const s=state[pi][li];
  // ★ 사용자가 복원된 행의 단가를 직접 수정하면, 그 행은 더 이상 "저장 당시 단가에 묶인
  //   복원 행"이 아니다. savedPrice까지 완전히 지워야 lineP()가 이 수정값을 확실히 따른다.
  //   itemName은 품목이 사라진 예외 상황의 표시용 fallback으로 남겨둔다.
  if (s.restored || s.savedPrice != null) {
    s.restored = false;
    delete s.savedPrice;
    delete s.savedDiscount;
  }
  s.customPrice=val===getP(s.itemId)?null:val;
  const p=lineP(pi,li), amt=s.qty>0?s.qty*p:0;
  const ae=document.getElementById(`ac-${pi}-${li}`);
  if (ae){ae.textContent=amt>0?fmt(amt):'—';ae.style.color=amt>0?'var(--t1)':'var(--t3)';}
  const tr=inp.closest('tr'), disc=lineDisc(pi,li);
  const it=items.find(x=>x.id===s.itemId), c=it?colorOf(it.id):null;
  if (disc) tr.style.background='#FCEBEB22';
  else tr.style.background=c?c.bg+'33':'';
  // 할인 태그 - 기존 전부 제거 후 필요시 새로 추가
  inp.parentNode.querySelectorAll('.dtag').forEach(t=>t.remove());
  if(disc){const b=document.createElement('span');b.className='dtag';b.textContent='할인';inp.parentNode.insertBefore(b,inp);}
  isDirty=true; updateSummary();
};

window.addLine = pi => { saveUndoSnapshot(); state[pi].push({itemId:0,customPrice:null,qty:0}); renderTable(); };
window.delLine = (pi,li) => { saveUndoSnapshot(); state[pi].splice(li,1); if(!state[pi].length)state[pi]=[{itemId:0,customPrice:null,qty:0}]; renderTable(); };

function updateSummary() {
  let total=0,qty=0,cnt=0;
  partners.forEach((_,pi) => {
    let has=false;
    (state[pi]||[]).forEach((_s,li) => {
      const it=_s.itemId?items.find(x=>x.id===_s.itemId):null;
      if(it&&_s.qty>0){total+=_s.qty*lineP(pi,li);qty+=_s.qty;has=true;}
    }); if(has)cnt++;
  });
  document.getElementById('s-total').textContent=fmtS(total)||'0';
  document.getElementById('s-qty').textContent=fmt(qty)||'0';
  document.getElementById('s-cnt').textContent=cnt;
  document.getElementById('ft-qty').textContent=qty>0?fmt(qty):'-';
  document.getElementById('ft-amt').textContent=total>0?fmt(total):'-';
}

function updateProgress() {
  const done=partners.filter((_,pi)=>state[pi]?.some(s=>s.itemId>0&&s.qty>0)).length;
  const total=partners.length, pct=total>0?Math.round(done/total*100):0;
  document.getElementById('pgtxt').textContent=`${done} / ${total}곳`;
  const fill=document.getElementById('pgfill');
  fill.style.width=pct+'%';
  fill.style.background=pct===100?'#16a34a':pct>=50?'#639922':'#d97706';
}

// ===== 저장 =====

// ===== 하루 데이터 초기화 =====
window.clearDay = function() {
  // ★ 반드시 현재 화면에 보이는 날짜만 초기화
  const date = document.getElementById('order-date').value;

  // 1차 확인
  if(!confirm(`📅 ${date} 하루치 데이터만 초기화합니다.\n\n정말 삭제할까요?`)) return;
  // 2차 확인 (대형사고 방지)
  if(!confirm(`⚠ 마지막 확인!\n\n${date} 데이터가 Firebase에서도 삭제됩니다.\n되돌리기가 불가능합니다.\n\n계속하시겠습니까?`)) return;

  // 초기화 전 undoStack에 스냅샷 저장 (화면 되돌리기용)
  saveUndoSnapshot();

  // ★ 현재 날짜(date)의 화면 state만 초기화
  partners.forEach((_,i) => { state[i] = [{itemId:0,customPrice:null,qty:0}]; });

  // ★ 현재 날짜의 단가만 초기화
  todayP = {};
  document.querySelectorAll('.pinput').forEach(inp => inp.value = '');
  document.getElementById('psaved').style.display = 'none';

  // ★ Firebase에서 현재 날짜(date)의 주문/단가를 한 번의 scheduleSync로 함께 삭제한다.
  //   (개별 scheduleSync를 두 번 호출하면 내부 clearTimeout(debounceTimer) 때문에
  //    앞의 예약이 뒤 호출로 취소되어 둘 중 하나만 반영될 위험이 있었음)
  const hadOrders = !!orders[date];
  const hadPrices = !!prices[date];
  delete orders[date];
  delete prices[date];
  if (hadOrders || hadPrices) {
    scheduleSync(async () => {
      if (hadOrders) await saveOrders_c(date, []);
      if (hadPrices) await savePrices_c(date, {});
    });
  }

  isDirty = false;
  renderTable();
  setSyncStatus('ok', `${date} 초기화 완료`);
  // ※ 초기화 후에는 undoStack도 비움 (Firebase도 삭제되었으므로)
  undoStack.length = 0;
  updateUndoBtn();
};

// ===== 날짜 이동 기능 =====
window.moveToDate = function() {
  const fromDate = document.getElementById('order-date').value;
  // 현재 입력된 데이터가 있는지 확인
  const hasData = partners.some((_,pi) => state[pi]?.some(s=>s.itemId>0&&s.qty>0));
  if(!hasData && !orders[fromDate]) { alert('이동할 데이터가 없습니다.'); return; }

  // 이동할 날짜 선택 다이얼로그
  const d = new Date(fromDate);
  d.setDate(d.getDate()+1);
  const nextDate = d.toISOString().slice(0,10);
  const targetDate = prompt(
    `현재 화면(${fromDate})의 데이터를 다른 날짜로 이동합니다.\n이동할 날짜를 입력하세요:`,
    nextDate
  );
  if(!targetDate) return;
  if(targetDate === fromDate) { alert('같은 날짜로는 이동할 수 없습니다.'); return; }
  if(!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) { alert('날짜 형식이 올바르지 않습니다.\n예) 2026-06-15'); return; }

  // 이미 해당 날짜에 데이터가 있으면 경고
  if(orders[targetDate]) {
    if(!confirm(`${targetDate}에 이미 데이터가 있습니다.\n덮어쓸까요?`)) return;
  }

  if(!confirm(`${fromDate} → ${targetDate}\n로 데이터를 이동할까요?`)) return;

  // 현재 state에서 rows 생성
  const rows = [];
  partners.forEach((name,i) => {
    (state[i]||[]).forEach((s,li) => {
      const it = s.itemId ? items.find(x=>x.id===s.itemId) : null;
      if((it||s.itemName)&&s.qty>0){
        const p=lineP(i,li);
        const nm=it?it.name:s.itemName;
        rows.push({partner:name,itemId:s.itemId,itemName:nm,qty:s.qty,price:p,amt:s.qty*p,discount:lineDisc(i,li)});
      }
    });
  });

  // 대상 날짜에 저장
  orders[targetDate] = rows;
  // 단가도 이동
  if(Object.keys(todayP).length > 0) {
    prices[targetDate] = Object.assign({}, todayP);
  }

  // 원래 날짜 삭제
  delete orders[fromDate];
  if(prices[fromDate]) delete prices[fromDate];

  // Firebase 저장 - 원래 날짜의 주문/단가를 모두 지우고, 대상 날짜에 모두 저장한다.
  // (deleteDoc은 문서가 없어도 에러 없이 성공 처리되므로 무조건 호출해도 안전하다)
  scheduleSync(async () => {
    await saveOrders_c(fromDate, []);   // 원래 날짜 주문 삭제
    await saveOrders_c(targetDate, rows); // 새 날짜 주문 저장
    await savePrices_c(fromDate, {});   // ★ 원래 날짜 단가 문서도 반드시 삭제
    if (prices[targetDate]) await savePrices_c(targetDate, prices[targetDate]); // 대상 날짜 단가 저장
  });

  // 화면을 이동한 날짜로 전환
  document.getElementById('order-date').value = targetDate;
  loadDay(targetDate);
  alert(`✅ ${targetDate} 로 이동 완료!`);
};

window.saveOrder = function() {
  const date=document.getElementById('order-date').value; if(!date)return;
  const miss=activeItems().filter(it=>!todayP[it.id]);
  const used=new Set();
  partners.forEach((_,pi)=>(state[pi]||[]).forEach(s=>{if(s.itemId&&s.qty>0)used.add(s.itemId);}));
  const warn=miss.filter(it=>used.has(it.id));
  if (warn.length>0&&!confirm(`⚠ 단가 미입력:\n${warn.map(it=>it.name).join(', ')}\n\n0원으로 저장합니까?`)) return;
  const rows=[];
  partners.forEach((name,i)=>{
    (state[i]||[]).forEach((s,li)=>{
      const it=s.itemId?items.find(x=>x.id===s.itemId):null;
      if((it||s.itemName)&&s.qty>0){
        const p=lineP(i,li);
        const nm=it?it.name:s.itemName; // 품목이 사라진 예외적 상황에서도 저장된 이름 보존
        // ★ discount는 customPrice 존재 여부가 아니라 lineDisc()로 판단해야
        //   복원된(아직 손대지 않은) 할인 행의 할인 여부가 재저장 시 사라지지 않는다
        rows.push({partner:name,itemId:s.itemId,itemName:nm,qty:s.qty,price:p,amt:s.qty*p,discount:lineDisc(i,li)});
      }
    });
  });
  if(!rows.length){
    // ★ 주문이 0건이어도 화면의 todayP를 방치하지 않고, 상황에 맞게 prices도 함께 처리한다.
    const priceMap = { ...todayP };
    const hasPrice = Object.keys(priceMap).length > 0;
    const hadOrders = !!orders[date];
    const hadPrices = !!prices[date];

    if (!hasPrice && !hadOrders && !hadPrices) {
      alert('저장할 데이터가 없습니다.');
      return;
    }

    if (!hasPrice && (hadOrders || hadPrices)) {
      // 상황 B/C: 주문도 단가도 없음(또는 단가를 전부 지움) → 둘 다 삭제
      if (!confirm('이 날짜의 주문과 단가를 모두 삭제할까요?')) return;
    } else if (hadOrders) {
      // 상황 A: 주문은 없지만(0건) 단가는 입력되어 있고, 기존에 저장된 주문이 있었음 → 주문만 정리
      if (!confirm('주문 수량이 없습니다. 기존 주문은 삭제하고 단가만 저장할까요?')) return;
    }
    // hasPrice && !hadOrders 인 경우(원래도 주문 없이 단가만 입력하는 상황)는 별도 확인 없이 조용히 저장

    delete orders[date];

    if (hasPrice) {
      prices[date] = priceMap;
      document.getElementById('psaved').style.display = 'inline';
    } else {
      delete prices[date];
      document.getElementById('psaved').style.display = 'none';
    }

    isDirty = false;

    scheduleSync(async () => {
      await savePrices_c(date, hasPrice ? priceMap : {});
      await saveOrders_c(date, []);
    });

    return;
  }
  // ★ 단가 저장(prices)과 주문 저장(orders)을 반드시 "한 번의" scheduleSync 안에서
  //   함께 처리한다. 예전에는 saveTodayP()가 자체적으로 scheduleSync()를 호출하고
  //   바로 이어서 주문 저장도 scheduleSync()를 호출해서, 내부 clearTimeout(debounceTimer)
  //   때문에 앞서 예약된 단가 저장이 취소되고 주문만 저장되는 버그가 있었다.
  orders[date] = rows;

  const priceMap = { ...todayP };
  if (Object.keys(priceMap).length > 0) {
    prices[date] = priceMap;
    document.getElementById('psaved').style.display = 'inline';
  } else {
    delete prices[date];
    document.getElementById('psaved').style.display = 'none';
  }

  isDirty = false;

  scheduleSync(async () => {
    await savePrices_c(date, priceMap);
    await saveOrders_c(date, rows);
  });
};

window.manualSync = async function() {
  setSyncStatus('ing','동기화 중...');
  try {
    // ★ 대기 중인 저장 큐(품목/거래처/단가/주문 등)를 먼저 완전히 실행한 뒤에
    //   클라우드에서 다시 불러와야 한다. 순서가 바뀌면 방금 추가한 데이터가
    //   loadFromCloud()로 덮어써져 사라질 수 있다.
    if (pendingSyncTasks.length > 0) {
      clearTimeout(debounceTimer); // 예약된 디바운스 타이머는 취소하되, 큐 자체는 그대로 즉시 실행
      const ok = await flushSyncQueue();
      if (!ok) {
        // flushSyncQueue()가 이미 '저장 실패' 상태를 표시했으므로,
        // 여기서 loadFromCloud()를 이어가지 않고 그대로 중단한다 (안전 우선).
        return;
      }
    }

    // ★ loadFromCloud()도 성공/실패를 반환하므로, 실패 시에는 loadDay()를 실행하지 않고
    //   '동기화 완료 ✓'가 표시되지 않도록 한다.
    const loaded = await loadFromCloud();
    if (!loaded) {
      // loadFromCloud() 내부에서 이미 '연결 오류' 상태를 표시했으므로 여기서는 중단만 한다.
      return;
    }

    loadDay(document.getElementById('order-date').value);
    setSyncStatus('ok','동기화 완료 ✓');
    updateLastSyncTime();
  } catch(e) {
    setSyncStatus('err','동기화 실패');
    console.error('Manual sync error:', e);
  }
};

// ===== 메모 =====
function loadMemo(date) {
  const memo=memos[date]||'';
  const btn=document.getElementById('mtbtn'), body=document.getElementById('mbody'), chev=document.getElementById('mtchev');
  document.getElementById('mta').value=memo;
  if(memo){
    btn.className='mtoggle hm'; document.getElementById('mtlbl').textContent='📝 메모 ✓';
    body.classList.add('open'); chev.style.transform='rotate(90deg)';
  } else {
    btn.className='mtoggle'; document.getElementById('mtlbl').textContent='📝 메모';
    body.classList.remove('open'); chev.style.transform='';
  }
}
window.toggleMemo = function() {
  const b=document.getElementById('mbody'), c=document.getElementById('mtchev');
  const o=b.classList.toggle('open'); c.style.transform=o?'rotate(90deg)':'';
};
window.saveMemo = function() {
  const date=document.getElementById('order-date').value;
  const text=document.getElementById('mta').value.trim();
  memos[date]=text; loadMemo(date);
  scheduleSync(() => saveMemo_c(date, text));
};
window.deleteMemo = function() {
  const date=document.getElementById('order-date').value;
  delete memos[date]; loadMemo(date);
  scheduleSync(() => saveMemo_c(date,''));
};

// ===== 검색 탭 전환 =====
// ===== 검색 초기화 =====
window.clearMemoSearch = function() {
  document.getElementById('mkw').value = '';
  document.getElementById('mf').value  = '';
  document.getElementById('mt').value  = '';
  document.getElementById('memores').innerHTML = '<div class="nodata">검색어를 입력하고 검색하세요</div>';
};
window.clearDiscSearch = function() {
  document.getElementById('disc-partner').value = 'all';
  document.getElementById('df').value = '';
  document.getElementById('dt').value = '';
  document.getElementById('disc-result').innerHTML = '<div class="nodata">조건을 선택하고 조회하세요</div>';
};

window.switchSearchTab = function(tab) {
  const tabs = ['order','price','disc','memo'];
  const colors = { order:'var(--acc)', price:'#0891b2', disc:'#dc2626', memo:'var(--acc)' };
  tabs.forEach(t => {
    const pane = document.getElementById('search-pane-'+t);
    const btn  = document.getElementById('search-tab-'+t);
    if (pane) pane.style.display = (t===tab) ? '' : 'none';
    if (btn) {
      btn.style.background = (t===tab) ? colors[t] : 'var(--bg2)';
      btn.style.color = (t===tab) ? '#fff' : 'var(--t2)';
    }
  });
  if (tab==='disc')  fillDiscPartnerSel();
  if (tab==='order') { fillOrderSearchSelects(); }
  if (tab==='price') { fillPriceSearchSelect(); }
};

// ===== 공용 CSV 다운로드 헬퍼 (UTF-8 BOM 포함, 한글 안 깨짐) =====
function downloadCsv(rows, filename) {
  const csvBody = rows.map(r => r.map(cell => {
    const s = String(cell==null?'':cell);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g,'""') + '"' : s;
  }).join(',')).join('\r\n');
  const csv = '\uFEFF' + csvBody;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// ===== 과거 데이터 기준 드롭다운 후보 (설정에 없어도 과거 주문에 있으면 포함) =====
function getAllPartnerCandidates() {
  const seen = new Set();
  const ordered = [];
  partners.forEach(p => { if (!seen.has(p)) { seen.add(p); ordered.push(p); } });
  const extraSet = new Set();
  Object.values(orders).forEach(rows => rows.forEach(r => {
    if (!seen.has(r.partner)) extraSet.add(r.partner);
  }));
  const extras = [...extraSet].sort();
  return [...ordered, ...extras]; // extras는 partners.includes()로 구분 가능
}
function getAllItemCandidates() {
  const list = [];
  const seenIds = new Set();
  items.filter(x=>x.active!==false).forEach(it=>{ list.push({id:it.id,name:it.name,active:true,extra:false}); seenIds.add(it.id); });
  items.filter(x=>x.active===false).forEach(it=>{ list.push({id:it.id,name:it.name,active:false,extra:false}); seenIds.add(it.id); });
  const extraMap = {};
  Object.values(orders).forEach(rows => rows.forEach(r => {
    if (!seenIds.has(r.itemId) && extraMap[r.itemId]==null) extraMap[r.itemId]=r.itemName;
  }));
  Object.entries(extraMap).forEach(([id,name])=>{ list.push({id:parseInt(id),name,active:false,extra:true}); });
  return list;
}

// ===== 주문 검색용 드롭다운 채우기 =====
function fillOrderSearchSelects() {
  const partnerSel = document.getElementById('os-partner');
  const itemSel = document.getElementById('os-item');
  if (!partnerSel || !itemSel) return;
  const curP = partnerSel.value, curI = itemSel.value;
  const allPartners = getAllPartnerCandidates();
  partnerSel.innerHTML = '<option value="all">전체</option>' +
    allPartners.map(p=>`<option value="${p}">${p}${partners.includes(p)?'':' (설정없음)'}</option>`).join('');
  if ([...partnerSel.options].some(o=>o.value===curP)) partnerSel.value = curP;

  const allItems = getAllItemCandidates();
  itemSel.innerHTML = '<option value="all">전체</option>' +
    allItems.map(it=>`<option value="${it.id}">${it.name}${it.active===false?(it.extra?' (설정없음)':' (비활성)'):''}</option>`).join('');
  if ([...itemSel.options].some(o=>o.value===curI)) itemSel.value = curI;
}
// ===== 단가 검색용 드롭다운 채우기 =====
function fillPriceSearchSelect() {
  const sel = document.getElementById('ps-item');
  if (!sel) return;
  const cur = sel.value;
  const allItems = getAllItemCandidates();
  sel.innerHTML = allItems.map(it=>`<option value="${it.id}">${it.name}${it.active===false?(it.extra?' (설정없음)':' (비활성)'):''}</option>`).join('');
  if (allItems.some(it=>String(it.id)===cur)) sel.value = cur;
}

// ===== 주문 검색 =====
window.clearOrderSearch = function() {
  document.getElementById('os-from').value='';
  document.getElementById('os-to').value='';
  document.getElementById('os-partner').value='all';
  document.getElementById('os-item').value='all';
  document.getElementById('os-kw').value='';
  document.getElementById('os-sort').value='date';
  document.getElementById('order-search-result').innerHTML='<div class="nodata">조건을 선택하고 검색하세요</div>';
  window._lastOrderSearchRows = null;
};

window.runOrderSearch = function() {
  const from = document.getElementById('os-from').value;
  const to = document.getElementById('os-to').value;
  const wrap = document.getElementById('order-search-result');
  if (!from || !to) { wrap.innerHTML = '<div class="nodata">기간을 선택해주세요</div>'; return; }
  const partnerFilter = document.getElementById('os-partner').value;
  const itemFilter = document.getElementById('os-item').value;
  const kw = document.getElementById('os-kw').value.trim().toLowerCase();
  const sortKey = document.getElementById('os-sort').value;

  let rows = [];
  Object.entries(orders).forEach(([date, dayRows]) => {
    if (date < from || date > to) return;
    dayRows.forEach(r => {
      if (partnerFilter !== 'all' && r.partner !== partnerFilter) return;
      if (itemFilter !== 'all' && String(r.itemId) !== String(itemFilter)) return;
      if (kw) {
        const hay = (r.partner + ' ' + r.itemName).toLowerCase();
        if (!hay.includes(kw)) return;
      }
      rows.push({ date, ...r });
    });
  });

  if (!rows.length) { wrap.innerHTML = '<div class="nodata">검색 결과가 없습니다</div>'; window._lastOrderSearchRows=null; return; }

  const sorters = {
    date:    (a,b)=> a.date===b.date ? 0 : (a.date>b.date?1:-1),
    partner: (a,b)=> a.partner.localeCompare(b.partner),
    item:    (a,b)=> a.itemName.localeCompare(b.itemName),
    qty:     (a,b)=> b.qty - a.qty,
    amt:     (a,b)=> b.amt - a.amt,
  };
  rows.sort(sorters[sortKey] || sorters.date);

  const totalQty = rows.reduce((a,r)=>a+r.qty,0);
  const totalAmt = rows.reduce((a,r)=>a+r.amt,0);
  const partnerSet = new Set(rows.map(r=>r.partner));
  const dateSet = new Set(rows.map(r=>r.date));

  const byItem = {};
  rows.forEach(r=>{
    if(!byItem[r.itemName]) byItem[r.itemName]={qty:0,amt:0,itemId:r.itemId};
    byItem[r.itemName].qty+=r.qty; byItem[r.itemName].amt+=r.amt;
  });
  const byPartner = {};
  rows.forEach(r=>{
    if(!byPartner[r.partner]) byPartner[r.partner]={qty:0,amt:0};
    byPartner[r.partner].qty+=r.qty; byPartner[r.partner].amt+=r.amt;
  });

  window._lastOrderSearchRows = rows;

  wrap.innerHTML = `
    <div class="scards" style="grid-template-columns:repeat(2,1fr);margin:10px 0;">
      <div class="scard"><div class="lb">검색된 주문 행</div><div class="vl">${fmt(rows.length)}건</div></div>
      <div class="scard"><div class="lb">거래처 수</div><div class="vl">${partnerSet.size}곳</div></div>
      <div class="scard"><div class="lb">주문일수</div><div class="vl">${dateSet.size}일</div></div>
      <div class="scard"><div class="lb">총 수량 / 금액</div><div class="vl" style="font-size:13px;">${fmt(totalQty)}박스 · ${fmtS(totalAmt)}원</div></div>
    </div>
    <div class="rsec" style="margin:0 12px 10px;">
      <div class="rtit">품목별 합계</div>
      ${Object.entries(byItem).sort((a,b)=>b[1].amt-a[1].amt).map(([nm,v])=>{
        const avg = v.qty>0?Math.round(v.amt/v.qty):0;
        return `<div style="display:flex;justify-content:space-between;font-size:12px;padding:5px 0;border-bottom:1px solid var(--bd);">
          <span>${itemDisplayName(v.itemId,nm)}</span>
          <span>${fmt(v.qty)}박스 · ${fmt(v.amt)}원 · 평균 ${fmt(avg)}원</span>
        </div>`;
      }).join('')}
    </div>
    <div class="rsec" style="margin:0 12px 10px;">
      <div class="rtit">거래처별 합계</div>
      ${Object.entries(byPartner).sort((a,b)=>b[1].amt-a[1].amt).map(([nm,v])=>`
        <div style="display:flex;justify-content:space-between;font-size:12px;padding:5px 0;border-bottom:1px solid var(--bd);">
          <span style="font-family:monospace;">${nm}</span>
          <span>${fmt(v.qty)}박스 · ${fmt(v.amt)}원</span>
        </div>`).join('')}
    </div>
    <div style="overflow-x:auto;margin:0 12px 10px;background:var(--bg2);border:1px solid var(--bd);border-radius:var(--r);">
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead><tr style="background:var(--bg);">
          <th style="padding:7px 8px;text-align:left;">날짜</th>
          <th style="padding:7px 8px;text-align:left;">거래처</th>
          <th style="padding:7px 8px;text-align:left;">품목</th>
          <th style="padding:7px 8px;text-align:right;">단가</th>
          <th style="padding:7px 8px;text-align:right;">수량</th>
          <th style="padding:7px 8px;text-align:right;">금액</th>
          <th style="padding:7px 8px;text-align:center;">할인</th>
        </tr></thead>
        <tbody>
        ${rows.map(r=>`<tr style="border-bottom:1px solid var(--bd);">
          <td style="padding:6px 8px;">${r.date}</td>
          <td style="padding:6px 8px;font-family:monospace;">${r.partner}</td>
          <td style="padding:6px 8px;">${itemDisplayName(r.itemId,r.itemName)}</td>
          <td style="padding:6px 8px;text-align:right;">${fmt(r.price)}</td>
          <td style="padding:6px 8px;text-align:right;">${fmt(r.qty)}</td>
          <td style="padding:6px 8px;text-align:right;">${fmt(r.amt)}</td>
          <td style="padding:6px 8px;text-align:center;${r.discount?'color:var(--red);':''}">${r.discount?'할인':'정상'}</td>
        </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div style="display:flex;justify-content:flex-end;margin:0 12px 20px;">
      <button class="btn btn-g btn-s" onclick="exportOrderSearchCsv('${from}','${to}')">📊 주문 검색 결과 내보내기</button>
    </div>`;
};

window.exportOrderSearchCsv = function(from,to) {
  const rows = window._lastOrderSearchRows || [];
  if (!rows.length) { alert('내보낼 데이터가 없습니다.'); return; }
  const csvRows = [['날짜','거래처','품목','단가','수량','금액','할인여부']];
  rows.forEach(r=>csvRows.push([r.date, r.partner, r.itemName, r.price, r.qty, r.amt, r.discount?'할인':'정상']));
  downloadCsv(csvRows, `주문검색_${from}_${to}.csv`);
};

// ===== 단가 검색 =====
window.clearPriceSearch = function() {
  document.getElementById('ps-from').value='';
  document.getElementById('ps-to').value='';
  document.getElementById('ps-basis').value='both';
  document.getElementById('ps-unit').value='daily';
  document.getElementById('price-search-result').innerHTML='<div class="nodata">품목과 기간을 선택하고 검색하세요</div>';
  if (window._priceSearchChart) { window._priceSearchChart.destroy(); window._priceSearchChart=null; }
  window._lastPriceSearchRows = null;
};

window.runPriceSearch = function() {
  const from = document.getElementById('ps-from').value;
  const to = document.getElementById('ps-to').value;
  const itemId = parseInt(document.getElementById('ps-item').value);
  const basis = document.getElementById('ps-basis').value;
  const unit = document.getElementById('ps-unit').value;
  const wrap = document.getElementById('price-search-result');
  if (!from || !to || !itemId) { wrap.innerHTML='<div class="nodata">품목과 기간을 선택해주세요</div>'; return; }

  const regByDate = {};
  Object.entries(prices).forEach(([date, map])=>{
    if (date<from||date>to) return;
    if (map[itemId]!=null) regByDate[date]=map[itemId];
  });

  const saleByDate = {};
  Object.entries(orders).forEach(([date, rows])=>{
    if (date<from||date>to) return;
    rows.forEach(r=>{
      if (r.itemId!==itemId) return;
      if (!saleByDate[date]) saleByDate[date]={qty:0, amt:0, min:Infinity, max:-Infinity};
      const d = saleByDate[date];
      d.qty += r.qty; d.amt += r.amt;
      if (r.price<d.min) d.min=r.price;
      if (r.price>d.max) d.max=r.price;
    });
  });

  const groupKey = (date) => {
    if (unit==='daily') return date;
    if (unit==='weekly') { const d=new Date(date); d.setDate(d.getDate()-d.getDay()); return d.toISOString().slice(0,10); }
    return date.slice(0,7);
  };

  const groups = {};
  const allDates = new Set([...Object.keys(regByDate), ...Object.keys(saleByDate)]);
  const sortedDates = [...allDates].sort();
  sortedDates.forEach(date=>{
    const key = groupKey(date);
    if (!groups[key]) groups[key] = { regList:[], qty:0, amt:0, min:Infinity, max:-Infinity };
    const g = groups[key];
    if (regByDate[date]!=null) g.regList.push(regByDate[date]);
    if (saleByDate[date]) {
      g.qty += saleByDate[date].qty;
      g.amt += saleByDate[date].amt;
      if (saleByDate[date].min<g.min) g.min=saleByDate[date].min;
      if (saleByDate[date].max>g.max) g.max=saleByDate[date].max;
    }
  });

  const keys = Object.keys(groups).sort();
  if (!keys.length) { wrap.innerHTML='<div class="nodata">해당 기간에 데이터가 없습니다</div>'; window._lastPriceSearchRows=null; return; }

  const tableRows = keys.map(key=>{
    const g = groups[key];
    const firstReg = g.regList.length ? g.regList[0] : null;
    const lastReg  = g.regList.length ? g.regList[g.regList.length-1] : null;
    const avgActual = g.qty>0 ? Math.round(g.amt/g.qty) : null;
    const minP = g.min===Infinity?null:g.min;
    const maxP = g.max===-Infinity?null:g.max;
    const diff = (avgActual!=null && lastReg!=null) ? (avgActual-lastReg) : null;
    return {key, firstReg, lastReg, avgActual, minP, maxP, qty:g.qty, amt:g.amt, diff};
  });

  window._lastPriceSearchRows = tableRows;
  window._lastPriceSearchMeta = {itemId, unit, basis};

  const itemObj = items.find(x=>x.id===itemId);
  let fallbackName = '';
  if (!itemObj) {
    outer: for (const rows of Object.values(orders)) { for (const r of rows) { if (r.itemId===itemId) { fallbackName=r.itemName; break outer; } } }
  }
  const itemNm = itemObj ? itemObj.name : fallbackName;

  let html = `<div style="padding:10px 14px 0;"><div style="font-size:13px;font-weight:600;margin-bottom:8px;">${itemDisplayName(itemId, itemNm)}</div>`;
  html += `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:12px;">
    <thead><tr style="background:var(--bg);">
      <th style="padding:6px 8px;text-align:left;">기간</th>
      ${basis!=='actual'?'<th style="padding:6px 8px;text-align:right;">등록단가</th>':''}
      ${basis!=='registered'?'<th style="padding:6px 8px;text-align:right;">실제평균</th><th style="padding:6px 8px;text-align:right;">최저</th><th style="padding:6px 8px;text-align:right;">최고</th><th style="padding:6px 8px;text-align:right;">판매수량</th><th style="padding:6px 8px;text-align:right;">판매금액</th>':''}
      ${basis==='both'?'<th style="padding:6px 8px;text-align:right;">차이</th>':''}
    </tr></thead><tbody>`;
  tableRows.forEach(r=>{
    const regDisp = (r.firstReg!=null && r.lastReg!=null)
      ? (r.firstReg===r.lastReg ? fmt(r.firstReg)+'원' : `${fmt(r.firstReg)}원 → ${fmt(r.lastReg)}원`)
      : '-';
    html += `<tr style="border-bottom:1px solid var(--bd);">
      <td style="padding:5px 8px;">${r.key}</td>
      ${basis!=='actual'?`<td style="padding:5px 8px;text-align:right;">${regDisp}</td>`:''}
      ${basis!=='registered'?`
        <td style="padding:5px 8px;text-align:right;">${r.avgActual!=null?fmt(r.avgActual)+'원':'-'}</td>
        <td style="padding:5px 8px;text-align:right;">${r.minP!=null?fmt(r.minP)+'원':'-'}</td>
        <td style="padding:5px 8px;text-align:right;">${r.maxP!=null?fmt(r.maxP)+'원':'-'}</td>
        <td style="padding:5px 8px;text-align:right;">${fmt(r.qty)}</td>
        <td style="padding:5px 8px;text-align:right;">${fmt(r.amt)}</td>`:''}
      ${basis==='both'?`<td style="padding:5px 8px;text-align:right;${r.diff!=null&&r.diff<0?'color:var(--red);':''}">${r.diff!=null?(r.diff>0?'+':'')+fmt(r.diff)+'원':'-'}</td>`:''}
    </tr>`;
  });
  html += `</tbody></table></div>`;
  html += `<div style="height:220px;margin-top:14px;"><canvas id="price-search-chart"></canvas></div>`;
  html += `<div style="display:flex;justify-content:flex-end;margin:12px 0 20px;"><button class="btn btn-g btn-s" onclick="exportPriceSearchCsv()">📊 단가 검색 결과 내보내기</button></div>`;
  html += `</div>`;
  wrap.innerHTML = html;

  if (window._priceSearchChart) window._priceSearchChart.destroy();
  const ctx = document.getElementById('price-search-chart');
  const labels = tableRows.map(r=>r.key);
  const regSeries = tableRows.map(r=> r.lastReg!=null ? r.lastReg : null);
  const actualSeries = tableRows.map(r=> r.avgActual!=null ? r.avgActual : null);
  window._priceSearchChart = new Chart(ctx, {
    type:'line',
    data:{ labels, datasets:[
      { label:'등록 단가', data:regSeries, borderColor:'#2563eb', backgroundColor:'transparent', spanGaps:true, tension:.2 },
      { label:'실제 평균 판매단가', data:actualSeries, borderColor:'#dc2626', backgroundColor:'transparent', spanGaps:true, tension:.2 },
    ]},
    options:{ responsive:true, maintainAspectRatio:false,
      plugins:{ legend:{display:true,position:'top',labels:{font:{size:10},boxWidth:10}},
        tooltip:{ callbacks:{ label:c=>` ${c.dataset.label}: ${fmt(c.parsed.y)}원` } } },
      scales:{ y:{ ticks:{callback:v=>fmt(v),font:{size:9}} }, x:{ ticks:{font:{size:9},maxRotation:45} } }
    }
  });
};

window.exportPriceSearchCsv = function() {
  const rows = window._lastPriceSearchRows;
  const meta = window._lastPriceSearchMeta;
  if (!rows || !rows.length || !meta) { alert('내보낼 데이터가 없습니다.'); return; }
  const csvRows = [['기간','등록단가(첫→마지막)','실제평균판매단가','최저판매단가','최고판매단가','판매수량','판매금액','차이']];
  rows.forEach(r=>{
    const regDisp = (r.firstReg!=null && r.lastReg!=null) ? (r.firstReg===r.lastReg? r.firstReg : `${r.firstReg}->${r.lastReg}`) : '';
    csvRows.push([r.key, regDisp, r.avgActual??'', r.minP??'', r.maxP??'', r.qty, r.amt, r.diff??'']);
  });
  const itemObj = items.find(x=>x.id===meta.itemId);
  const itemNm = itemObj ? itemObj.name : 'item';
  const ym = (document.getElementById('ps-from').value||'').slice(0,7) || 'all';
  downloadCsv(csvRows, `단가검색_${itemNm}_${ym}.csv`);
};

function fillDiscPartnerSel() {
  const sel = document.getElementById('disc-partner');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="all">전체 거래처</option>';
  partners.forEach(p => { const o=document.createElement('option'); o.value=p; o.textContent=p; sel.appendChild(o); });
  if (cur) sel.value = cur;
}

// ===== 할인 내역 검색 =====
window.runDiscSearch = function() {
  const fp   = document.getElementById('disc-partner').value;
  const from = document.getElementById('df').value;
  const to   = document.getElementById('dt').value;
  const wrap = document.getElementById('disc-result');

  if (!from || !to) { wrap.innerHTML='<div class="nodata">기간을 선택해 주세요</div>'; return; }

  // 할인 거래 추출
  const discRows = [];
  Object.entries(orders).forEach(([date, rows]) => {
    if (date < from || date > to) return;
    rows.forEach(r => {
      if (!r.discount) return;
      if (fp !== 'all' && r.partner !== fp) return;
      discRows.push({ date, ...r });
    });
  });

  if (!discRows.length) {
    wrap.innerHTML = '<div class="nodata">해당 기간에 할인 내역이 없습니다</div>';
    return;
  }

  // 거래처별 그룹화
  const byPartner = {};
  discRows.forEach(r => {
    if (!byPartner[r.partner]) byPartner[r.partner] = {};
    const key = r.itemName;
    if (!byPartner[r.partner][key]) byPartner[r.partner][key] = [];
    byPartner[r.partner][key].push(r);
  });

  let html = '';
  let grandTotalLoss = 0;

  Object.entries(byPartner).sort().forEach(([pname, itemMap]) => {
    let partnerLoss = 0;
    let partnerHtml = '';

    Object.entries(itemMap).sort().forEach(([itemName, rows]) => {
      // 날짜 범위별로 연속 그룹 묶기
      rows.sort((a,b) => a.date > b.date ? 1 : -1);

      // 가격별 그룹화 (같은 할인가 연속 구간)
      const priceGroups = [];
      rows.forEach(r => {
        const last = priceGroups[priceGroups.length-1];
        // 해당 날짜의 정상 단가 찾기
        const normalPrice = prices[r.date]?.[r.itemId] || 0;
        const discountAmt = normalPrice > 0 ? normalPrice - r.price : 0;
        if (last && last.price === r.price && last.normalPrice === normalPrice) {
          last.qty += r.qty;
          last.endDate = r.date;
          last.rows.push(r);
        } else {
          priceGroups.push({ price:r.price, normalPrice, discountAmt, qty:r.qty, startDate:r.date, endDate:r.date, rows:[r] });
        }
      });

      priceGroups.forEach(g => {
        const totalQty  = g.qty;
        const lossAmt   = g.discountAmt > 0 ? g.discountAmt * totalQty : 0;
        partnerLoss    += lossAmt;
        const dateRange = g.startDate === g.endDate ? g.startDate : `${g.startDate.slice(5)} ~ ${g.endDate.slice(5)}`;
        const discStr   = g.normalPrice > 0 ? `${fmt(g.normalPrice)}원 → ${fmt(g.price)}원 (${fmt(g.discountAmt)}원 할인)` : `${fmt(g.price)}원 (정상가 미등록)`;
        partnerHtml += `
          <div style="padding:8px 13px;border-bottom:1px solid var(--bd);background:var(--bg);">
            <div style="font-size:11px;color:var(--t2);margin-bottom:3px;">📅 ${dateRange}</div>
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:4px;">
              <span style="font-size:13px;font-weight:500;">${itemDisplayName(g.rows[0].itemId, itemName)}</span>
              <span style="font-size:12px;color:var(--red);">${discStr}</span>
            </div>
            <div style="display:flex;justify-content:space-between;margin-top:3px;">
              <span style="font-size:12px;color:var(--t2);">총 ${fmt(totalQty)}박스</span>
              ${lossAmt>0 ? `<span style="font-size:12px;font-weight:500;color:var(--red);">손실 ${fmt(lossAmt)}원</span>` : '<span style="font-size:11px;color:var(--t3);">정상가 미등록</span>'}
            </div>
          </div>`;
      });
    });

    grandTotalLoss += partnerLoss;
    html += `
      <div style="margin:8px 12px;background:var(--bg2);border:1px solid var(--bd);border-radius:var(--r);overflow:hidden;">
        <div style="padding:10px 13px;background:var(--red-l);border-bottom:1px solid var(--red-b);display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:14px;font-weight:600;font-family:monospace;color:var(--red);">${pname}</span>
          ${partnerLoss>0 ? `<span style="font-size:13px;font-weight:600;color:var(--red);">총 손실 ${fmt(partnerLoss)}원</span>` : ''}
        </div>
        ${partnerHtml}
      </div>`;
  });

  // 전체 손실 합계
  const summary = `
    <div style="margin:8px 12px 0;padding:12px 14px;background:#fff3f3;border:1px solid var(--red-b);border-radius:var(--r);display:flex;justify-content:space-between;align-items:center;">
      <span style="font-size:13px;font-weight:600;color:var(--red);">💸 전체 할인 손실 합계</span>
      <span style="font-size:16px;font-weight:700;color:var(--red);">${fmt(grandTotalLoss)}원</span>
    </div>
    <div style="margin:4px 12px 0;font-size:11px;color:var(--t3);padding:0 2px;">※ 정상 단가가 등록된 날짜만 손실 계산됩니다</div>`;

  wrap.innerHTML = summary + html + '<div style="height:24px;"></div>';
};

window.runMemoSearch = function() {
  const kw=document.getElementById('mkw').value.trim().toLowerCase();
  const from=document.getElementById('mf').value, to=document.getElementById('mt').value;
  const res=Object.entries(memos).filter(([d,t])=>{
    if(from&&d<from)return false; if(to&&d>to)return false;
    if(kw&&!t.toLowerCase().includes(kw))return false; return true;
  }).sort(([a],[b])=>b>a?1:-1);
  const wrap=document.getElementById('memores');
  if(!res.length){wrap.innerHTML='<div class="nodata">검색 결과가 없습니다</div>';return;}
  wrap.innerHTML=res.map(([date,text])=>{
    const hi=kw?text.replace(new RegExp(kw,'gi'),m=>`<mark style="background:#FDE68A;">${m}</mark>`):text;
    return `<div class="mrc"><div class="mrd">📅 ${date}</div><div class="mrt">${hi}</div></div>`;
  }).join('');
};

// ===== 통계 =====
// ===== 빠른 기간 버튼 (통계/할인검색 공용) =====
window.setQuickRange = function(fromId, toId, kind) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  const fmtDate = d => d.toISOString().slice(0,10);
  let from, to;
  if (kind === 'today') {
    from = to = fmtDate(now);
  } else if (kind === 'week') {
    const d = new Date(now); d.setDate(d.getDate() - d.getDay());
    from = fmtDate(d);
    to = fmtDate(now);
  } else if (kind === 'month') {
    from = `${y}-${String(m+1).padStart(2,'0')}-01`;
    to = fmtDate(now);
  } else if (kind === 'lastmonth') {
    const pm = prevMonth();
    from = pm.from; to = pm.to;
  } else if (kind === 'last30') {
    const d = new Date(now); d.setDate(d.getDate()-29);
    from = fmtDate(d); to = fmtDate(now);
  } else if (kind === 'year') {
    from = `${y}-01-01`; to = fmtDate(now);
  } else return;
  document.getElementById(fromId).value = from;
  document.getElementById(toId).value = to;
};

window.runStat = function() {
  const from=document.getElementById('sf').value, to=document.getElementById('st').value;
  if(!from||!to)return;
  const data=[];
  Object.entries(orders).forEach(([date,rows])=>{if(date>=from&&date<=to)rows.forEach(r=>data.push({date,...r}));});
  const tA=data.reduce((a,r)=>a+r.amt,0), tQ=data.reduce((a,r)=>a+r.qty,0);
  document.getElementById('sc-total').textContent=tA>0?fmtS(tA)+'원':'-';
  document.getElementById('sc-qty').textContent=tQ>0?fmt(tQ)+'박스':'-';
  const pm=prevMonth();
  const prev=[];Object.entries(orders).forEach(([d,rows])=>{if(d>=pm.from&&d<=pm.to)rows.forEach(r=>prev.push(r));});
  const pA=prev.reduce((a,r)=>a+r.amt,0), pQ=prev.reduce((a,r)=>a+r.qty,0);
  const dh=(c,p)=>{if(!p||!c)return'';const d=Math.round((c-p)/p*100);if(d>0)return`<span class="dup">▲${d}% 전월</span>`;if(d<0)return`<span class="ddn">▼${Math.abs(d)}% 전월</span>`;return'';};
  document.getElementById('sc-total-d').innerHTML=dh(tA,pA);
  document.getElementById('sc-qty-d').innerHTML=dh(tQ,pQ);
  const am={};const qtyByItem={};const itemIdByName={};
  data.forEach(r=>{am[r.itemName]=(am[r.itemName]||0)+r.amt;qtyByItem[r.itemName]=(qtyByItem[r.itemName]||0)+r.qty;if(itemIdByName[r.itemName]==null)itemIdByName[r.itemName]=r.itemId;});
  const rank=Object.entries(am).sort((a,b)=>b[1]-a[1]).slice(0,5);
  if(rank.length){
    document.getElementById('rsec').style.display='block';
    const mx=rank[0][1]||1;
    document.getElementById('rlist').innerHTML=rank.map(([nm,val],i)=>{
      const it=items.find(x=>x.name===nm);const c=it?colorOf(it.id):COLORS[0];
      const q=qtyByItem[nm]||0;
      const avgP=q>0?Math.round(val/q):0; // ★ 평균 판매단가 = 총 판매금액 / 총 판매수량 (할인 실제 판매가 반영)
      const dispName = itemDisplayName(itemIdByName[nm], nm);
      return `<div class="ritem"><div class="rmed">${['🥇','🥈','🥉','4','5'][i]}</div>
        <div class="rinfo"><div class="rnm">${dispName} <span style="font-size:10px;color:var(--t2);font-weight:400;">· 평균 ${fmt(avgP)}원</span></div>
          <div class="rbbg"><div class="rbfill" style="width:${Math.round(val/mx*100)}%;background:${c.ch};"></div></div>
        </div><div class="rvl">${fmtS(val)}원</div></div>`;
    }).join('');
  } else document.getElementById('rsec').style.display='none';

  // ★ 7-4 / 1-7. 할인 손실 요약: 전체 할인 건수/수량과, 손실 계산 가능/불가능 건수를 구분해서 보여준다.
  {
    const discRows = data.filter(r => r.discount);
    const lossSec = document.getElementById('disc-loss-sec');
    if (discRows.length) {
      let lossTotal=0;
      const totalDiscQty = discRows.reduce((a,r)=>a+r.qty,0); // 할인 표시된 전체 수량
      let computableCount=0, noPriceCount=0, anomalyCount=0;
      const lossByPartner={}, lossByItem={};
      discRows.forEach(r=>{
        const normal = prices[r.date]?.[r.itemId] || 0;
        if (normal<=0) { noPriceCount++; return; } // 정상가 미등록 - 손실 계산에서 제외
        const loss = (normal - r.price) * r.qty;
        if (loss < 0) { anomalyCount++; return; } // 정상가보다 오히려 비싸게 판매됐는데 할인 표시된 이상 케이스
        computableCount++;
        lossTotal += loss;
        lossByPartner[r.partner]=(lossByPartner[r.partner]||0)+loss;
        lossByItem[r.itemName]=(lossByItem[r.itemName]||0)+loss;
      });
      const topPartners=Object.entries(lossByPartner).sort((a,b)=>b[1]-a[1]).slice(0,5);
      const topItems=Object.entries(lossByItem).sort((a,b)=>b[1]-a[1]).slice(0,5);
      lossSec.style.display='block';
      document.getElementById('disc-loss-summary').innerHTML = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px;">
          <div style="background:var(--red-l);border-radius:8px;padding:8px 10px;"><div style="font-size:10px;color:var(--t2);">할인 표시 건수</div><div style="font-size:15px;font-weight:600;">${discRows.length}건</div></div>
          <div style="background:var(--red-l);border-radius:8px;padding:8px 10px;"><div style="font-size:10px;color:var(--t2);">할인 표시 수량</div><div style="font-size:15px;font-weight:600;">${fmt(totalDiscQty)}박스</div></div>
          <div style="background:var(--bg);border:1px solid var(--bd);border-radius:8px;padding:8px 10px;"><div style="font-size:10px;color:var(--t2);">손실 계산 가능 건수</div><div style="font-size:14px;font-weight:600;">${computableCount}건</div></div>
          <div style="background:var(--bg);border:1px solid var(--bd);border-radius:8px;padding:8px 10px;"><div style="font-size:10px;color:var(--t2);">정상가 미등록 건수</div><div style="font-size:14px;font-weight:600;">${noPriceCount}건</div></div>
          <div style="background:var(--red-l);border-radius:8px;padding:8px 10px;grid-column:1/-1;"><div style="font-size:10px;color:var(--t2);">정상가 대비 손실액</div><div style="font-size:17px;font-weight:700;color:var(--red);">${fmt(lossTotal)}원</div></div>
        </div>
        ${noPriceCount>0 ? `<div style="font-size:11px;color:var(--amb);background:var(--amb-l);border:1px solid var(--amb-b);border-radius:6px;padding:7px 9px;margin-bottom:6px;">⚠ 정상가가 등록되지 않아 손실액 계산에서 제외된 할인 행이 ${noPriceCount}건 있습니다.</div>` : ''}
        ${anomalyCount>0 ? `<div style="font-size:11px;color:var(--red);background:var(--red-l);border:1px solid var(--red-b);border-radius:6px;padding:7px 9px;margin-bottom:6px;">⚠ 정상가보다 판매가가 높은데 할인으로 표시된 행이 ${anomalyCount}건 있습니다. 입력 실수인지 확인해주세요.</div>` : ''}
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <div>
            <div style="font-size:11px;font-weight:600;color:var(--t2);margin-bottom:5px;">거래처 TOP5</div>
            ${topPartners.map(([nm,v])=>`<div style="display:flex;justify-content:space-between;font-size:12px;padding:3px 0;"><span style="font-family:monospace;">${nm}</span><span style="color:var(--red);">${fmt(v)}원</span></div>`).join('') || '<div class="nodata" style="padding:8px;font-size:11px;">데이터 없음</div>'}
          </div>
          <div>
            <div style="font-size:11px;font-weight:600;color:var(--t2);margin-bottom:5px;">품목 TOP5</div>
            ${topItems.map(([nm,v])=>`<div style="display:flex;justify-content:space-between;font-size:12px;padding:3px 0;"><span>${nm}</span><span style="color:var(--red);">${fmt(v)}원</span></div>`).join('') || '<div class="nodata" style="padding:8px;font-size:11px;">데이터 없음</div>'}
          </div>
        </div>`;
    } else {
      lossSec.style.display='none';
    }
  }

  // ★ 거래처별 매출 순위 TOP10
  const partnerAmt={};data.forEach(r=>{partnerAmt[r.partner]=(partnerAmt[r.partner]||0)+r.amt;});
  const partnerRank=Object.entries(partnerAmt).sort((a,b)=>b[1]-a[1]).slice(0,10);
  const prsec=document.getElementById('partner-rsec');
  if(partnerRank.length&&prsec){
    prsec.style.display='block';
    const pmx=partnerRank[0][1]||1;
    document.getElementById('partner-rlist').innerHTML=partnerRank.map(([nm,val],i)=>{
      const medals=['🥇','🥈','🥉','4','5','6','7','8','9','10'];
      return `<div class="ritem"><div class="rmed" style="font-size:${i<3?'14px':'11px'};">${medals[i]}</div>
        <div class="rinfo"><div class="rnm">${nm}</div>
          <div class="rbbg"><div class="rbfill" style="width:${Math.round(val/pmx*100)}%;background:#378ADD;"></div></div>
        </div><div class="rvl">${fmtS(val)}원</div></div>`;
    }).join('');
  } else if(prsec) prsec.style.display='none';

  // ★ 기간별 매출 차트 (일별/주별/월별)
  const byDay={};const byDayQty={};
  data.forEach(r=>{const k=r.date.slice(5);byDay[k]=(byDay[k]||0)+r.amt;byDayQty[k]=(byDayQty[k]||0)+r.qty;});
  const labels=Object.keys(byDay).sort().slice(-30);
  const ctx=document.getElementById('mchart');if(mChart)mChart.destroy();
  mChart=new Chart(ctx,{type:'bar',
    data:{labels,datasets:[
      {label:'금액',data:labels.map(k=>byDay[k]||0),backgroundColor:'#378ADD88',borderColor:'#378ADD',borderWidth:1,yAxisID:'y'},
      {label:'수량',data:labels.map(k=>byDayQty[k]||0),type:'line',borderColor:'#639922',backgroundColor:'transparent',yAxisID:'y2',tension:.3,pointRadius:2}
    ]},
    options:{responsive:true,maintainAspectRatio:true,aspectRatio:2.2,interaction:{mode:'index',intersect:false},
      plugins:{legend:{display:true,position:'top',labels:{font:{size:10},boxWidth:10}},
        tooltip:{callbacks:{label:c=>c.dataset.label==='금액'?' 금액: '+fmt(c.parsed.y)+'원':' 수량: '+fmt(c.parsed.y)+'박스'}}},
      scales:{y:{position:'left',ticks:{callback:v=>fmtS(v),font:{size:9}},grid:{color:'rgba(0,0,0,0.04)'}},
        y2:{position:'right',ticks:{callback:v=>fmt(v),font:{size:9}},grid:{display:false}},
        x:{ticks:{font:{size:9},maxRotation:45},grid:{display:false}}}}});
  document.getElementById('ctit').textContent=`일별 판매금액 / 수량 (최근 ${labels.length}일)`;

  // ★ 품목별 도넛 차트
  const amtMap={},qtyMap={};data.forEach(r=>{amtMap[r.itemName]=(amtMap[r.itemName]||0)+r.amt;qtyMap[r.itemName]=(qtyMap[r.itemName]||0)+r.qty;});
  const iLabels=Object.keys(amtMap).sort();
  const bgC=iLabels.map(l=>{const it=items.find(x=>x.name===l);return it?colorOf(it.id).ch+'bb':'#88888866';});
  const bdC=iLabels.map(l=>{const it=items.find(x=>x.name===l);return it?colorOf(it.id).ch:'#888';});
  if(window._chartItemAmt)window._chartItemAmt.destroy();
  if(window._chartItemQty)window._chartItemQty.destroy();
  const donutEl1=document.getElementById('chart-item-amt');
  const donutEl2=document.getElementById('chart-item-qty');
  if(donutEl1&&iLabels.length){
    window._chartItemAmt=new Chart(donutEl1,{type:'doughnut',
      data:{labels:iLabels,datasets:[{data:iLabels.map(l=>amtMap[l]||0),backgroundColor:bgC,borderColor:bdC,borderWidth:1}]},
      options:{responsive:true,maintainAspectRatio:true,aspectRatio:0.9,layout:{padding:35},
        plugins:{legend:{display:true,position:'bottom',labels:{font:{size:10},boxWidth:10}},
          tooltip:{callbacks:{label:c=>{const tot=c.dataset.data.reduce((a,b)=>a+b,0);return ' '+c.label+': '+fmtS(c.parsed)+'원 ('+Math.round(c.parsed/tot*100)+'%)';}}}}}});
  }
  if(donutEl2&&iLabels.length){
    window._chartItemQty=new Chart(donutEl2,{type:'doughnut',
      data:{labels:iLabels,datasets:[{data:iLabels.map(l=>qtyMap[l]||0),backgroundColor:bgC,borderColor:bdC,borderWidth:1}]},
      options:{responsive:true,maintainAspectRatio:true,aspectRatio:0.9,layout:{padding:35},
        plugins:{legend:{display:true,position:'bottom',labels:{font:{size:10},boxWidth:10}},
          tooltip:{callbacks:{label:c=>{const tot=c.dataset.data.reduce((a,b)=>a+b,0);return ' '+c.label+': '+fmt(c.parsed)+'박스 ('+Math.round(c.parsed/tot*100)+'%)';}}}}}});
  }
};


// ===== 세금계산서 팝업 =====
let taxHiddenPartners = new Set(); // 세금계산서에서 완전히 숨긴 거래처 (목록/합계 모두 제외)
let taxChecklistOpen  = false;
let taxCurrentYm      = null;

window.showTaxInvoice = function() {
  const modal = document.getElementById('tax-modal');
  if (!modal) return;
  const d = new Date();
  const ym = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
  document.getElementById('tax-month').value = ym;
  modal.style.display = 'block';
  runTaxInvoice();
};
window.closeTaxModal = function() {
  document.getElementById('tax-modal').style.display = 'none';
};

// 해당 월의 거래처별 합계 계산 (체크리스트/결과 테이블 공용)
// ★ 반환 형식: [거래처명, {qty,amt}, isExtra]
//   isExtra=true → 현재 설정(partners)에는 없지만 과거 주문에는 남아있는 거래처
//   (예: 설정에서 삭제된 거래처) → 세금계산서에서 절대 누락되면 안 되므로 맨 뒤에 붙여 표시한다.
function computeTaxMonthTotals(ym) {
  const from = ym + '-01';
  const lastDay = new Date(parseInt(ym.slice(0,4)), parseInt(ym.slice(5,7)), 0).getDate();
  const to = ym + '-' + String(lastDay).padStart(2,'0');
  const partnerMap = {};
  Object.entries(orders).forEach(([date, rows]) => {
    if (date < from || date > to) return;
    rows.forEach(r => {
      if (!partnerMap[r.partner]) partnerMap[r.partner] = { qty: 0, amt: 0 };
      partnerMap[r.partner].qty += r.qty;
      partnerMap[r.partner].amt += r.amt;
    });
  });
  // 1) 현재 partners 배열에 있는 거래처는 설정 순서대로
  const ordered = partners.filter(name => partnerMap[name]).map(name => [name, partnerMap[name], false]);
  // 2) orders에는 있지만 현재 partners에는 없는 거래처(삭제됨) - 맨 뒤에 이름순으로
  const extras = Object.keys(partnerMap)
    .filter(name => !partners.includes(name))
    .sort()
    .map(name => [name, partnerMap[name], true]);
  return [...ordered, ...extras];
}

window.runTaxInvoice = function() {
  const ym = document.getElementById('tax-month').value;
  if (!ym) return;
  taxCurrentYm = ym;

  const fullList = computeTaxMonthTotals(ym);
  const toggleBox = document.getElementById('tax-checklist-toggle');

  if (!fullList.length) {
    document.getElementById('tax-result').innerHTML = '<div class="nodata">해당 월 거래 내역이 없습니다</div>';
    toggleBox.style.display = 'none';
    document.getElementById('tax-partner-checklist').style.display = 'none';
    return;
  }

  toggleBox.style.display = 'block';
  renderTaxChecklist(fullList);   // 체크리스트는 조회 시 1회만 렌더링
  renderTaxResultTable();         // 결과 테이블만 별도 렌더링 (체크 시 이 함수만 다시 호출됨)
};

// ===== 거래처 선택(숨김) 체크리스트 - 조회 시 1회만 렌더링, 토글해도 다시 그리지 않음 =====
function renderTaxChecklist(fullList) {
  const box = document.getElementById('tax-partner-checklist');
  box.innerHTML = fullList.map(([name,,isExtra]) => {
    const isHidden = taxHiddenPartners.has(name);
    const extraBadge = isExtra ? ' <span style="font-size:9px;color:#9ca3af;background:#f3f4f6;padding:1px 5px;border-radius:8px;">설정 없음</span>' : '';
    return `<label data-partner="${name}" style="display:flex;align-items:center;gap:6px;font-size:12px;padding:6px 8px;background:${isHidden?'#fff':'#fff7d6'};border:1px solid ${isHidden?'#e5e7eb':'#fcd34d'};border-radius:6px;cursor:pointer;margin-bottom:5px;">
      <input type="checkbox" ${isHidden?'':'checked'} onchange="onToggleTaxPartner('${name}', this)" style="width:15px;height:15px;cursor:pointer;flex-shrink:0;">
      <span style="font-family:monospace;${isHidden?'color:var(--t3);text-decoration:line-through;':''}">${name}</span>${extraBadge}
    </label>`;
  }).join('');
  updateTaxChecklistSummary(fullList.length);
}

function updateTaxChecklistSummary(totalCount) {
  const hiddenCount = [...taxHiddenPartners].filter(name => partners.includes(name)).length;
  const summary = document.getElementById('tax-checklist-summary');
  if (summary) summary.textContent = `⚙ 거래처 선택 (${hiddenCount>0 ? hiddenCount+'곳 숨김' : '전체 표시 중'})`;
}

window.toggleTaxChecklist = function() {
  taxChecklistOpen = !taxChecklistOpen;
  document.getElementById('tax-partner-checklist').style.display = taxChecklistOpen ? 'block' : 'none';
  document.getElementById('tax-checklist-arrow').textContent = taxChecklistOpen ? '접기 ▲' : '펼치기 ▼';
};

// ★ 체크박스 토글 시 체크리스트 전체를 다시 그리지 않고, 해당 라벨의 스타일만 직접 변경한다.
//   이렇게 하면 체크리스트 스크롤 위치가 절대 흔들리지 않는다. 결과 테이블만 다시 그린다.
window.onToggleTaxPartner = function(name, checkboxEl) {
  if (taxHiddenPartners.has(name)) taxHiddenPartners.delete(name);
  else taxHiddenPartners.add(name);

  const isHidden = taxHiddenPartners.has(name);
  const label = checkboxEl.closest('label');
  if (label) {
    label.style.background   = isHidden ? '#fff' : '#fff7d6';
    label.style.borderColor  = isHidden ? '#e5e7eb' : '#fcd34d';
    const span = label.querySelector('span');
    if (span) {
      span.style.color = isHidden ? 'var(--t3)' : '';
      span.style.textDecoration = isHidden ? 'line-through' : '';
    }
  }

  const fullList = computeTaxMonthTotals(taxCurrentYm);
  updateTaxChecklistSummary(fullList.length);
  renderTaxResultTable(); // 결과 테이블만 갱신 - 체크리스트는 그대로 유지되어 스크롤 안 밀림
};

// ===== 결과 테이블 렌더링 (체크박스 토글마다 이 함수만 다시 호출됨) =====
function renderTaxResultTable() {
  const wrap = document.getElementById('tax-result');
  const ym = taxCurrentYm;
  const fullList = computeTaxMonthTotals(ym);
  const list = fullList.filter(([name]) => !taxHiddenPartners.has(name));
  const [y, m] = ym.split('-');

  if (!list.length) {
    wrap.innerHTML = '<div class="nodata">선택된 거래처가 없습니다 (전체 숨김 상태)</div>';
    return;
  }

  const total    = list.reduce((a,[,v]) => a + v.amt, 0);
  const totalQty = list.reduce((a,[,v]) => a + v.qty, 0);
  const hiddenCount = fullList.length - list.length;

  wrap.innerHTML = `
    <div style="padding:12px 14px;background:#f8fafc;border-bottom:1px solid var(--bd);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
      <span style="font-size:13px;color:var(--t2);">${y}년 ${parseInt(m)}월 · ${list.length}개 거래처${hiddenCount>0?` (전체 ${fullList.length}곳 중)`:''}</span>
      <span style="font-size:14px;font-weight:600;color:var(--grn);">합계 ${fmt(total)}원</span>
    </div>
    <div style="overflow-x:auto;">
    <table style="width:100%;border-collapse:collapse;font-size:13px;">
      <thead>
        <tr style="background:#e8f5e9;">
          <th style="padding:9px 12px;text-align:left;font-weight:600;color:#14532d;border-bottom:2px solid #86efac;">거래처</th>
          <th style="padding:9px 12px;text-align:right;font-weight:600;color:#14532d;border-bottom:2px solid #86efac;">수량(박스)</th>
          <th style="padding:9px 12px;text-align:right;font-weight:600;color:#14532d;border-bottom:2px solid #86efac;">공급가액(원)</th>
        </tr>
      </thead>
      <tbody>
        ${list.map(([name, v, isExtra], i) => `
          <tr style="background:${i%2===0?'#fff':'#f9fafb'};border-bottom:1px solid #e5e7eb;">
            <td style="padding:9px 12px;font-family:monospace;font-weight:600;">${name}${isExtra?' <span style="font-size:9px;font-family:sans-serif;font-weight:500;color:#9ca3af;background:#f3f4f6;padding:1px 5px;border-radius:8px;">설정 없음</span>':''}</td>
            <td style="padding:9px 12px;text-align:right;">${fmt(v.qty)}</td>
            <td style="padding:9px 12px;text-align:right;font-weight:500;">${fmt(v.amt)}</td>
          </tr>`).join('')}
      </tbody>
      <tfoot>
        <tr style="background:#dcfce7;border-top:2px solid #86efac;">
          <td style="padding:10px 12px;font-weight:700;color:#14532d;">합계</td>
          <td style="padding:10px 12px;text-align:right;font-weight:700;color:#14532d;">${fmt(totalQty)}</td>
          <td style="padding:10px 12px;text-align:right;font-weight:700;color:#14532d;">${fmt(total)}</td>
        </tr>
      </tfoot>
    </table>
    </div>
    <div style="padding:12px 14px;display:flex;gap:8px;justify-content:flex-end;border-top:1px solid var(--bd);">
      <button class="btn btn-g btn-s" onclick="exportTaxInvoiceExcel('${ym}')">📊 엑셀로 내보내기</button>
    </div>`;
}

// ===== 세금계산서 엑셀(CSV, UTF-8 BOM) 내보내기 =====
// 라이브러리 없이 CSV로 생성 - 엑셀에서 그대로 열리고 한글도 깨지지 않는다.
window.exportTaxInvoiceExcel = function(ym) {
  const fullList = computeTaxMonthTotals(ym);
  const list = fullList.filter(([name]) => !taxHiddenPartners.has(name));
  if (!list.length) { alert('내보낼 거래처가 없습니다.'); return; }

  const total    = list.reduce((a,[,v]) => a + v.amt, 0);
  const totalQty = list.reduce((a,[,v]) => a + v.qty, 0);

  const rows = [];
  rows.push(['거래처', '수량', '공급가액']);
  list.forEach(([name, v, isExtra]) => rows.push([isExtra ? `${name}(설정없음)` : name, v.qty, v.amt]));
  rows.push(['합계', totalQty, total]);

  const csvBody = rows.map(r => r.map(cell => {
    const s = String(cell);
    // 콤마/따옴표/줄바꿈이 포함된 셀은 큰따옴표로 감싼다
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g,'""') + '"' : s;
  }).join(',')).join('\r\n');

  const csv = '\uFEFF' + csvBody; // UTF-8 BOM - 엑셀에서 한글 깨짐 방지
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url;
  a.download = `세금계산서_요약_${ym}.csv`;
  a.click();
  URL.revokeObjectURL(url);
};

// ===== 폰트 크기 조절 =====
let tableFontScale = 100; // 기본 100%
window.adjustFontSize = function(dir) {
  if (dir === 0) { tableFontScale = 100; }
  else { tableFontScale = Math.max(70, Math.min(150, tableFontScale + dir * 5)); }
  localStorage.setItem('onion_font_scale', tableFontScale);
  applyFontScale();
};
function applyFontScale() {
  const scale = tableFontScale / 100;
  // 주문 테이블 폰트 크기 적용
  const style = document.getElementById('font-scale-style') || (() => {
    const s = document.createElement('style'); s.id = 'font-scale-style';
    document.head.appendChild(s); return s;
  })();
  style.textContent = `.otbl td { font-size: ${Math.round(12 * scale)}px !important; }
    .otbl th { font-size: ${Math.round(11 * scale)}px !important; }
    .qinp { font-size: ${Math.round(11 * scale)}px !important; }
    .pricinp { font-size: ${Math.round(10 * scale)}px !important; }
    .ibadge { font-size: ${Math.round(10 * scale)}px !important; }`;
  const lbl = document.getElementById('font-size-lbl');
  const val = document.getElementById('font-size-val');
  if (lbl) lbl.textContent = tableFontScale === 100 ? '기본 (100%)' : `${tableFontScale}%`;
  if (val) val.textContent = tableFontScale + '%';
}

// ===== 정산 =====
function fillSettleSel() {
  const sel=document.getElementById('sep');sel.innerHTML='<option value="all">전체</option>';
  partners.forEach(p=>{const o=document.createElement('option');o.value=p;o.textContent=p;sel.appendChild(o);});
}
const wkStart=ds=>{const d=new Date(ds);d.setDate(d.getDate()-d.getDay());return d.toISOString().slice(0,10);};
const wkLabel=sun=>{const d=new Date(sun),s=`${d.getMonth()+1}/${d.getDate()}`;d.setDate(d.getDate()+6);return `${s}~${d.getMonth()+1}/${d.getDate()}`;};
window.runSettle = function() {
  const from=document.getElementById('sef').value, to=document.getElementById('set').value;
  const fp=document.getElementById('sep').value, mode=document.getElementById('sem').value;
  if(!from||!to){document.getElementById('setres').innerHTML='<div class="nodata">기간을 선택해 주세요</div>';return;}
  const all=[];
  Object.entries(orders).forEach(([date,rows])=>{if(date<from||date>to)return;rows.forEach(r=>{if(fp!=='all'&&r.partner!==fp)return;all.push({date,...r});});});
  if(!all.length){document.getElementById('setres').innerHTML='<div class="nodata">데이터가 없습니다</div>';return;}
  const pList=fp==='all'?[...new Set(all.map(r=>r.partner))].sort():[fp];
  let html='';
  pList.forEach(pn=>{
    const pRows=all.filter(r=>r.partner===pn);if(!pRows.length)return;
    const grps={};
    pRows.forEach(r=>{
      const gk=mode==='weekly'?wkStart(r.date):r.date.slice(0,7);
      if(!grps[gk])grps[gk]={days:{}};
      if(!grps[gk].days[r.date])grps[gk].days[r.date]={items:[],qty:0,amt:0};
      grps[gk].days[r.date].items.push(r);grps[gk].days[r.date].qty+=r.qty;grps[gk].days[r.date].amt+=r.amt;
    });
    const tQ=pRows.reduce((a,r)=>a+r.qty,0), tA=pRows.reduce((a,r)=>a+r.amt,0);
    let rows='';
    Object.keys(grps).sort().forEach(gk=>{
      const g=grps[gk], gl=mode==='weekly'?wkLabel(gk):gk;
      const gQ=Object.values(g.days).reduce((a,d)=>a+d.qty,0), gA=Object.values(g.days).reduce((a,d)=>a+d.amt,0);
      rows+=`<tr class="sg"><td colspan="2">${mode==='weekly'?'주':'월'}: ${gl}</td><td class="tr">${fmt(gQ)}</td><td class="tr">${fmt(gA)}</td></tr>`;
      Object.keys(g.days).sort().forEach(day=>{
        const dd=g.days[day], dow=['일','월','화','수','목','금','토'][new Date(day).getDay()], isSun=new Date(day).getDay()===0;
        rows+=`<tr class="sd"><td style="color:${isSun?'#c00':'#222'};">${day.slice(5)}(${dow})</td><td></td><td class="tr">${fmt(dd.qty)}</td><td class="tr" style="font-weight:600;">${fmt(dd.amt)}</td></tr>`;
        dd.items.forEach(r=>{rows+=`<tr class="si"><td>${itemDisplayName(r.itemId,r.itemName)}</td><td class="tr">${fmt(r.price)}</td><td class="tr">${fmt(r.qty)}</td><td class="tr">${fmt(r.amt)}</td></tr>`;});
      });
    });
    rows+=`<tr class="st"><td colspan="2">합계</td><td class="tr">${fmt(tQ)}박스</td><td class="tr">${fmt(tA)}원</td></tr>`;
    html+=`<div class="setcard"><div class="setph"><span style="font-size:14px;font-weight:600;font-family:monospace;">${pn}</span><span style="font-size:11px;color:#6b7280;">${from}~${to}</span></div>
      <div style="overflow-x:auto;"><table class="settbl" style="min-width:260px;">
        <thead><tr><th>날짜</th><th class="tr">단가</th><th class="tr">수량</th><th class="tr">금액</th></tr></thead>
        <tbody>${rows}</tbody></table></div></div>`;
  });
  document.getElementById('setres').innerHTML=html;
};

// ===== 설정 =====
function renderItemSettings() {
  document.getElementById('ilist').innerHTML=items.map((it,idx)=>{
    const c=colorOf(it.id);
    return `<div style="display:flex;align-items:center;gap:7px;padding:7px 0;border-bottom:1px solid var(--bd);">
      <div style="display:flex;flex-direction:column;gap:0;">
        <button onclick="moveItem(${idx},-1)" ${idx===0?'disabled':''} style="border:none;background:none;cursor:pointer;font-size:11px;padding:0;color:${idx===0?'var(--t3)':'var(--t1)'};line-height:1;">▲</button>
        <button onclick="moveItem(${idx},1)" ${idx===items.length-1?'disabled':''} style="border:none;background:none;cursor:pointer;font-size:11px;padding:0;color:${idx===items.length-1?'var(--t3)':'var(--t1)'};line-height:1;">▼</button>
      </div>
      <span style="font-size:11px;font-weight:500;padding:2px 7px;border-radius:20px;background:${c.bg};color:${c.tc};flex:1;">${it.name}${it.active===false?' (비활성)':''}</span>
      ${it.active!==false
        ?`<button class="btn btn-a btn-s" style="font-size:11px;" onclick="deactivateItem(${it.id})">비활성화</button>`
        :`<button class="btn btn-g btn-s" style="font-size:11px;" onclick="restoreItem(${it.id})">복원</button>`}
    </div>`;
  }).join('');
}
// ★ 품목은 itemId로 주문 행과 연결되어 있어서 배열 순서만 바꿔도 기존 주문 데이터는 그대로 유지된다.
window.moveItem = function(idx, dir) {
  const j = idx + dir;
  if (j < 0 || j >= items.length) return;
  [items[idx], items[j]] = [items[j], items[idx]];
  renderItemSettings(); renderPriceGrid(); renderItemTabs(); renderTable();
  fillOrderSearchSelects(); fillPriceSearchSelect();
  scheduleSync(saveItems);
};
window.addItem = function() {
  const n=document.getElementById('new-item').value.trim(); if(!n)return;
  // 품목은 itemId 기준으로 연결되어 있어 위험도는 낮지만, 실무 혼동 방지를 위해 이름 중복을 막는다.
  if (items.some(x=>x.name===n)) { alert('이미 존재하는 품목명입니다.'); return; }
  items.push({id:nextItemId,name:n,active:true}); nextItemId++;
  document.getElementById('new-item').value='';
  renderItemSettings(); renderPriceGrid(); renderItemTabs();
  fillOrderSearchSelects(); fillPriceSearchSelect();
  scheduleSync(saveItems);
};
window.deactivateItem = function(id) {
  const it=items.find(x=>x.id===id); if(!it)return;
  if(!confirm(`'${it.name}' 비활성화합니까?
이미 입력/저장된 주문 데이터는 그대로 보존됩니다.
(신규 입력 화면에서만 숨겨집니다)`))return;
  it.active=false;
  // ★ state는 절대 건드리지 않는다 - 이미 입력된 주문 행이 사라지는 버그의 원인이었음
  if (activeItem === id) activeItem = 0;
  renderItemSettings(); renderPriceGrid(); renderItemTabs(); renderTable();
  fillOrderSearchSelects(); fillPriceSearchSelect();
  scheduleSync(saveItems);
};
window.restoreItem = function(id) {
  items.find(x=>x.id===id).active=true;
  renderItemSettings(); renderPriceGrid(); renderItemTabs(); renderTable();
  fillOrderSearchSelects(); fillPriceSearchSelect();
  scheduleSync(saveItems);
};
function renderPartnerSettings() {
  document.getElementById('plist').innerHTML=partners.map((name,i)=>`
    <div style="display:flex;align-items:center;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--bd);gap:7px;">
      <div style="display:flex;flex-direction:column;gap:0;">
        <button onclick="movePartner(${i},-1)" ${i===0?'disabled':''} style="border:none;background:none;cursor:pointer;font-size:11px;padding:0;color:${i===0?'var(--t3)':'var(--t1)'};line-height:1;">▲</button>
        <button onclick="movePartner(${i},1)" ${i===partners.length-1?'disabled':''} style="border:none;background:none;cursor:pointer;font-size:11px;padding:0;color:${i===partners.length-1?'var(--t3)':'var(--t1)'};line-height:1;">▼</button>
      </div>
      <span style="font-family:monospace;font-size:13px;font-weight:500;flex:1;">${name}</span>
      <button class="btn btn-r btn-s" style="font-size:11px;" onclick="deletePartner(${i})">삭제</button>
    </div>`).join('');
}
// ★ 거래처는 state가 배열 인덱스(pi)로 연결되어 있으므로, 순서를 바꾸기 전에
//   "거래처명 -> 입력행" 맵을 만들어두고 새 순서에 맞춰 다시 매핑해야 주문 데이터가 안전하다.
window.movePartner = function(idx, dir) {
  const j = idx + dir;
  if (j < 0 || j >= partners.length) return;

  const oldStateByPartner = {};
  partners.forEach((p,i) => { oldStateByPartner[p] = state[i] || [{itemId:0,customPrice:null,qty:0}]; });

  [partners[idx], partners[j]] = [partners[j], partners[idx]];

  partners.forEach((p,i) => { state[i] = oldStateByPartner[p] || [{itemId:0,customPrice:null,qty:0}]; });

  renderPartnerSettings(); renderTable(); fillSettleSel(); fillDiscPartnerSel(); fillOrderSearchSelects();
  scheduleSync(savePartners);
};
window.addPartner = function() {
  const name=document.getElementById('new-partner').value.trim(); if(!name)return;
  // ★ movePartner()가 거래처명 기준으로 state를 재매핑하므로, 이름 중복은 반드시 막아야 한다.
  if (partners.includes(name)) { alert('이미 존재하는 거래처입니다.'); return; }
  partners.push(name); state[partners.length-1]=[{itemId:0,customPrice:null,qty:0}];
  document.getElementById('new-partner').value='';
  renderPartnerSettings(); renderTable(); fillSettleSel(); fillOrderSearchSelects();
  scheduleSync(savePartners);
};
window.deletePartner = function(idx) {
  const name = partners[idx];
  // ★ 과거 주문 데이터에 등장하는 거래처는 삭제를 막는다.
  //   삭제를 허용하면 loadDay()의 partners.indexOf(row.partner) 매칭이 실패해서
  //   화면에 복원되지 않고, 그 상태로 저장하면 데이터가 유실될 위험이 있다.
  const usedInOrders = Object.values(orders).some(rows => rows.some(r => r.partner === name));
  if (usedInOrders) {
    alert(`'${name}' 거래처는 과거 주문 내역이 있어 삭제할 수 없습니다.\n(주문 데이터 보호를 위한 제한입니다)`);
    return;
  }
  if(!confirm(`'${name}' 삭제합니까?`))return;
  partners.splice(idx,1);
  for(let i=idx;i<partners.length;i++) state[i]=state[i+1]||[{itemId:0,customPrice:null,qty:0}];
  delete state[partners.length];
  renderPartnerSettings(); renderTable(); fillSettleSel(); fillOrderSearchSelects();
  scheduleSync(savePartners);
};

// ===== JSON 백업 =====
window.exportData = function() {
  const data={version:'3.0',exportDate:new Date().toISOString(),items,partners,orders,prices,memos};
  const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a'); a.href=url; a.download=`onion_backup_${today()}.json`; a.click();
  URL.revokeObjectURL(url);
};
window.importData = function() {
  const inp=document.createElement('input'); inp.type='file'; inp.accept='.json';
  inp.onchange=async e=>{
    const file=e.target.files[0]; if(!file)return;
    const reader=new FileReader();
    reader.onload=async ev=>{
      try{
        const d=JSON.parse(ev.target.result);
        if(!confirm('기존 클라우드 데이터를 덮어씁니다. 계속합니까?'))return;
        setSyncStatus('ing','복원 중...');
        const batch=writeBatch(db);
        if(d.orders) Object.entries(d.orders).forEach(([date,rows])=>{batch.set(doc(db,'orders',date),{rows,updatedAt:new Date().toISOString()});});
        if(d.prices) Object.entries(d.prices).forEach(([date,map])=>{batch.set(doc(db,'prices',date),{map,updatedAt:new Date().toISOString()});});
        if(d.memos)  Object.entries(d.memos).forEach(([date,content])=>{batch.set(doc(db,'memos',date),{content,updatedAt:new Date().toISOString()});});
        await batch.commit();
        if(d.orders) Object.assign(orders,d.orders);
        if(d.prices) Object.assign(prices,d.prices);
        if(d.memos)  Object.assign(memos,d.memos);
        setSyncStatus('ok','복원 완료 ✓');
        alert('가져오기 완료!');
        loadDay(document.getElementById('order-date').value);
      }catch{ setSyncStatus('err','복원 실패'); alert('파일 형식 오류'); }
    }; reader.readAsText(file);
  }; inp.click();
};
