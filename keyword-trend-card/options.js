const $ = (id) => document.getElementById(id);
const status = (t, color) => { $('status').textContent = t; $('status').style.color = color || '#222'; };

function setBadge(on) {
  $('badge').textContent = on ? '연결됨' : '키 미등록';
  $('badge').className = 'badge ' + (on ? 'on' : 'off');
}

// 광고계정 주소를 통째로 붙여넣어도 숫자만 뽑는다.
function normalizeCustomerId(v) {
  const m = v.match(/ad-accounts\/(\d+)/);
  if (m) return m[1];
  return v.replace(/\D/g, '');
}

async function load() {
  const { naver = {} } = await chrome.storage.local.get('naver');
  $('customerId').value = naver.customerId || '';
  $('accessLicense').value = naver.accessLicense || '';
  $('secretKey').value = naver.secretKey || '';
  setBadge(!!(naver.customerId && naver.accessLicense && naver.secretKey));
}

$('customerId').addEventListener('change', () => {
  $('customerId').value = normalizeCustomerId($('customerId').value.trim());
});

$('save').addEventListener('click', async () => {
  const cfg = {
    customerId: normalizeCustomerId($('customerId').value.trim()),
    accessLicense: $('accessLicense').value.trim(),
    secretKey: $('secretKey').value.trim(),
  };
  $('customerId').value = cfg.customerId;
  if (!cfg.customerId || !cfg.accessLicense || !cfg.secretKey) {
    status('세 칸을 모두 채워 주세요.', '#b42318');
    return;
  }
  status('네이버에 연결해 보는 중...');
  const res = await chrome.runtime.sendMessage({ type: 'verifyNaver', cfg });
  if (!res?.ok) {
    status('연결 실패: ' + (res?.error || '알 수 없는 오류') + '\nCUSTOMER_ID, 엑세스라이선스, 비밀키가 같은 광고 계정의 값인지 확인하세요.', '#b42318');
    return;
  }
  await chrome.storage.local.set({ naver: cfg });
  await chrome.storage.local.remove('cache');
  setBadge(true);
  status(`연결됐어요. 테스트로 '유튜브'를 조회했더니 월 ${res.total != null ? res.total.toLocaleString('ko-KR') : '-'}회가 나왔어요.\n이제 아무 페이지에서나 텍스트를 드래그하고 우클릭 → 트렌드 보기를 눌러 보세요.`, '#0a7a35');
});

$('remove').addEventListener('click', async () => {
  await chrome.storage.local.remove(['naver', 'cache']);
  await load();
  status('키를 삭제했어요.');
});

$('clear').addEventListener('click', async () => {
  await chrome.storage.local.remove(['cache', 'googleCooldownUntil']);
  status('캐시를 비우고 구글 대기를 해제했어요.');
});

load();
