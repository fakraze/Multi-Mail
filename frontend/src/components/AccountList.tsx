import { Plus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

type AccountListProps = {
  accounts: string[]
  activeAccounts: string[]
  onToggle: (account: string, active: boolean) => void
  onDisconnect: (account: string) => void
  onConnect: () => void
}

function AccountList({ accounts, activeAccounts, onToggle, onDisconnect, onConnect }: AccountListProps) {
  return (
    <div className="account-list" aria-label="Connected accounts">
      {accounts.map((account) => (
        <div className="account-row" key={account}>
          <label className="account-toggle">
            <Checkbox
              checked={activeAccounts.includes(account)}
              onCheckedChange={(checked) => onToggle(account, checked === true)}
              aria-label={`Include ${account}`}
            />
            <span title={account}>{account}</span>
          </label>
          <Button className="disconnect-button" variant="link" size="sm"
            aria-label={`Disconnect ${account}`} onClick={() => onDisconnect(account)}>
            Disconnect
          </Button>
        </div>
      ))}
      {accounts.length > 0 && (
        <Button variant="ghost" size="sm" className="add-account-button" onClick={onConnect}>
          <Plus aria-hidden="true" size={16} /> Add another account
        </Button>
      )}
    </div>
  )
}

export default AccountList
