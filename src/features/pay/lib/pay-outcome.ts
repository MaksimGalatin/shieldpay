// Чем закончилась просьба к кошельку. Кошелёк САМ отправляет платёж в сеть, поэтому потерянный ответ — не отказ:
// до 24.12.2026 экран писал «Payment not sent», возвращал кнопку «Pay», и человек мог заплатить дважды.
// Теперь исход решает сеть: платёж найден — оплачено; срок его blockhash вышел, а платежа нет — можно платить снова.

const text = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? String(e.message) : typeof e === 'string' ? e : '')
const code = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String(e.code) : '')

/** true — кошелёк точно ничего не отправил: человек отказался, вход не разрешён или кошелька нет. Всё прочее неизвестно. */
export function walletRefused(e: unknown): boolean {
  return ['-1', '-3', 'ERROR_WALLET_NOT_FOUND', 'ERROR_ASSOCIATION_CANCELLED'].includes(code(e)) || /association cancell?ed by user/i.test(`${code(e)} ${text(e)}`)
}

/** Понятные слова вместо имён классов Java. */
export function plainError(e: unknown): string {
  const t = `${code(e)} ${text(e)}`
  if (/ERROR_WALLET_NOT_FOUND|no installed wallet/i.test(t)) return 'No wallet app was found on this phone. Install a Solana wallet and try again.'
  if (/time(d)?[ _-]?out/i.test(t)) return 'The wallet did not answer in time. Open the wallet app, unlock it and try again.'
  if (/network request failed|fetch failed|unable to resolve host/i.test(t)) return 'No connection to the network. Check the internet and try again.'
  return text(e).replace(/^(?:[a-z]\w*\.)+\w+(?:Exception|Error):\s*/i, '').trim() || 'Something went wrong. Try again.'
}
