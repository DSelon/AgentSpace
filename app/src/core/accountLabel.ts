import type { Account } from '../shared/types'

/** 계정의 표시 이름: 이메일, 못 얻었으면 계정 이름. 화면과 활동 로그가 같은 함수를 쓴다. */
export function accountLabel(account: Pick<Account, 'email' | 'name'>): string {
  return account.email ?? account.name
}
