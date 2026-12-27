"""ShieldPay на телефоне: обновление поверх прошлой версии, оплата учебным кошельком, атака на кассу. Только devnet."""
import base64, json, os, re, subprocess, sys, time, urllib.error, urllib.parse, urllib.request
import cv2
from solders.hash import Hash
from solders.instruction import AccountMeta, Instruction
from solders.keypair import Keypair
from solders.message import Message
from solders.pubkey import Pubkey
from solders.system_program import TransferParams, transfer
from solders.transaction import Transaction

APP, SHOP = 'com.codeeternal.shieldpay', 'JCYfDrXsYD12JBvzfxGpT3GqKrFRzJc2rrUwS62kYEQS'
RPC, MEMO = 'https://api.devnet.solana.com', Pubkey.from_string('Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH')
os.makedirs('out', exist_ok=True)
T0 = time.time()
results = []


def say(*a): print(f'[{time.time() - T0:5.0f}s]', *a, flush=True)
def adb(*a, raw=False):
    r = subprocess.run(['adb', *a], capture_output=True, timeout=180).stdout
    return r if raw else r.decode('utf8', 'replace')
def sh(c): return adb('shell', c)
def shot(n):
    open(f'out/{n}.png', 'wb').write(adb('exec-out', 'screencap', '-p', raw=True))
def ui():
    sh('uiautomator dump /sdcard/u.xml')
    out = []
    for n in re.findall(r'<node [^>]*>', adb('exec-out', 'cat', '/sdcard/u.xml')):
        g = lambda k: (re.search(' ' + k + r'="([^"]*)"', n) or ['', ''])[1]
        b = [int(x) for x in re.findall(r'\d+', g('bounds'))]
        out.append((g('text') or g('content-desc'), g('class').split('.')[-1], ((b[0] + b[2]) // 2, (b[1] + b[3]) // 2) if len(b) == 4 else (0, 0)))
    return out
def texts(): return [t for t, _, _ in ui() if t]
def find(p, wait=40, cls=None):
    end = time.time() + wait
    while True:
        s = ui()
        for t, c, xy in s:
            if re.search(p, t) and (not cls or cls == c): return xy
        for t, c, xy in s:
            if t in ('Wait', 'Close app') and any("responding" in x[0] for x in s): tap(xy); break
        if time.time() > end:
            shot('fail'); say('не нашла:', p, '| на экране:', [t for t, _, _ in s if t]); return None
        time.sleep(1)
def tap(xy): sh(f'input tap {xy[0]} {xy[1]}')
def press(p, wait=40):
    xy = find(p, wait)
    if not xy: raise SystemExit(f'нет кнопки {p}')
    tap(xy); time.sleep(1)
def field(wait=20):
    end = time.time() + wait
    while time.time() < end:
        for t, c, xy in ui():
            if c == 'EditText': return xy
    shot('fail'); raise SystemExit('нет поля ввода')
def type_in(s):
    tap(field()); time.sleep(1); sh('input keyevent 123'); sh('input keyevent ' + ' '.join(['67'] * 40))
    for i in range(0, len(s), 20): sh(f"input text '{s[i:i + 20]}'"); time.sleep(.3)
    time.sleep(1)
    if 'mInputShown=true' in sh('dumpsys input_method'): sh('input keyevent 111')
    time.sleep(1)
def check(name, ok, extra=''):
    results.append((name, bool(ok))); say('ПРОШЛО ' if ok else 'ПРОВАЛ ', name, extra)
def version(): return re.search(r'versionName=(\S+)', sh(f'dumpsys package {APP}'))[1]
def launch(): sh(f'monkey -p {APP} -c android.intent.category.LAUNCHER 1'); time.sleep(6)


def rpc(m, *p):
    for n in range(9):
        try:
            q = urllib.request.Request(RPC, json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': m, 'params': list(p)}).encode(), {'content-type': 'application/json'})
            r = json.load(urllib.request.urlopen(q, timeout=30))
            if 'result' not in r: raise RuntimeError(str(r)[:300])
            return r['result']
        except urllib.error.HTTPError as e:
            if e.code != 429: raise
            time.sleep(3 + 2 * n)
    raise SystemExit('узел devnet ограничил запросы')
assert rpc('getGenesisHash') == 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', 'это не devnet'
KEY = Keypair.from_seed(bytes.fromhex(os.environ['TEST_KEY']))
say('учебный кошелёк', KEY.pubkey(), rpc('getBalance', str(KEY.pubkey()))['value'] / 1e9)


def move(dst, lamports, ref=None):
    i = transfer(TransferParams(from_pubkey=KEY.pubkey(), to_pubkey=dst, lamports=lamports))
    return Instruction(i.program_id, bytes(i.data), list(i.accounts) + ([AccountMeta(ref, False, False)] if ref else []))
def memo(t): return Instruction(MEMO, t.encode(), [])
def push(ixs, bh=None, wait=True):
    bh = bh or Hash.from_string(rpc('getLatestBlockhash', {'commitment': 'confirmed'})['value']['blockhash'])
    s = rpc('sendTransaction', base64.b64encode(bytes(Transaction([KEY], Message.new_with_blockhash(ixs, KEY.pubkey(), bh), bh))).decode(), {'encoding': 'base64', 'preflightCommitment': 'confirmed'})
    while wait:
        x = rpc('getSignatureStatuses', [s])['value'][0] or {}
        if x.get('confirmationStatus') in ('confirmed', 'finalized'):
            assert x.get('err') is None, x; break
        time.sleep(1)
    return s


def invoice(name):
    press('^Receive$'); find('^Create invoice$'); type_in('0.5'); press('^Create invoice$')
    find('^RESERVED$'); time.sleep(1); shot(name)
    url, _, _ = cv2.QRCodeDetector().detectAndDecode(cv2.imread(f'out/{name}.png'))
    assert url.startswith('solana:' + SHOP), 'QR не прочитан: ' + url
    q = urllib.parse.parse_qs(url.split('?')[1]); say('счёт', url)
    return url, round(float(q['amount'][0]) * 1e9), q['memo'][0], Pubkey.from_string(q['reference'][0])
def state():
    for t in texts():
        if t in ('RESERVED', 'CONFIRMED', 'EXPIRED'): return t


# 1. Обновление подписанным файлом поверх 1.0.4
say(adb('install', 'old.apk').strip(), adb('install', 'wallet.apk').strip(), 'было', version()); launch()
press('^Receive$', 90); type_in(SHOP); press('^Use this address$'); find('^Create invoice$'); shot('1_old')
say(adb('install', '-r', 'new.apk').strip()); launch(); press('^Receive$', 90)
kept = find('^Create invoice$', 20); shot('2_updated')
check('обновление поверх 1.0.4, адрес магазина сохранился', kept and version() == '1.0.5', version())

# 2. Настоящая оплата учебным кошельком
url, lam, note, ref = invoice('3_invoice')
sh('logcat -c'); press('^Wallet$'); press('^Connect Wallet$'); press('^AUTHORIZE$'); find('Disconnect')
raw = [l for l in adb('logcat', '-d').splitlines() if 'Generated a new keypair' in l][-1]
payer = Pubkey(bytes(int(x) % 256 for x in re.search(r'pub=\[([^\]]+)\]', raw)[1].split(',')))
push([move(payer, lam + 1_500_000)]); say('покупатель', payer)
press('^Pay$'); type_in(url); press('^Check this link$'); find('^Pay with my wallet$'); shot('4_check')
press('^Pay with my wallet$'); press('^AUTHORIZE$'); press('^SEND TRANSACTION TO CLUSTER$')
paid = find('^Paid', 40); shot('5_paid')
check('покупатель видит «Оплачено»', paid, [t for t in texts() if t.startswith('Paid')])
press('^Receive$'); ok = find('^CONFIRMED$', 40); shot('6_confirmed')
check('касса подтвердила настоящую оплату', ok, [t for t in texts() if 'receipt' in t or 'Paid in full' in t])

# 3. Атака: два счёта в одном переводе и 26 пустых сделок с ключом счёта
press('^Wallet$'); press('^Disconnect')  # с подключённым кошельком касса выставляет счёт на него, а не на адрес магазина
if find('^Connect Wallet$', 8) is None: press('^Disconnect')
url, lam, note, ref = invoice('7_second_invoice')
shop = Pubkey.from_string(SHOP)
say('два счёта одной сделкой', push([move(shop, lam, ref), memo(note), memo('ShieldPay другойсчёт')]))
time.sleep(12); s = state(); shot('8_two_invoices')
check('касса НЕ приняла один перевод за два счёта', s == 'RESERVED', [t for t in texts() if 'invoice' in t.lower()][:3])
sent = 0
for i in range(26):
    push([move(KEY.pubkey(), 1, ref), memo(f'junk {i}')], wait=False); sent += 1
time.sleep(4); s = state(); say('пустых сделок', sent, s)
say('честная оплата', push([move(shop, lam, ref), memo(note)]))
for i in range(4): push([move(KEY.pubkey(), 1, ref), memo(f'junk late {i}')], wait=False)
ok = find('^CONFIRMED$', 90); shot('9_confirmed_after_junk')
check('26 пустых сделок не спрятали настоящую оплату', s == 'RESERVED' and ok)

for n, r in results: print('ПРОШЛО' if r else 'ПРОВАЛ', n)
print('ИТОГО', sum(r for _, r in results), 'из 5')
sys.exit(0 if len(results) == 5 and all(r for _, r in results) else 1)
