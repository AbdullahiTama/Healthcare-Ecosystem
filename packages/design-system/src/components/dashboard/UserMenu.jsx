import { ChevronDown } from 'lucide-react'
import { theme } from '../../theme'
import { Avatar } from '../ui/Avatar'
import { ActionMenu } from '../ui/ActionMenu'

// UserMenu — identity + account actions, one implementation for the three
// places both apps currently hand-roll it (CareHub Sidebar footer, CareHub
// TopBar avatar/role pill, CareFind AdminSidebar user chip).
//
// The menu itself is ActionMenu (keyboard and focus rules there). Keyboard: trigger is aria-haspopup="menu"/aria-expanded; opening moves focus
// to the first item, ArrowUp/ArrowDown cycle, Escape closes and returns focus
// to the trigger, and a click outside closes. With no `items` it degrades to a
// static identity chip (no menu semantics on a control that opens nothing).
export function UserMenu({ name, role, avatar, items = [], align = 'right', collapsed = false, triggerLabel, className, style = {} }) {
  if (items.length === 0) {
    return (
      <div className={className} style={{ display: 'flex', alignItems: 'center', gap: theme.space[4], maxWidth: 220, padding: '5px 8px', ...style }}>
        <TriggerBody name={name} role={role} avatar={avatar} collapsed={collapsed} />
      </div>
    )
  }
  return (
    <ActionMenu
      items={items}
      align={align}
      className={className}
      style={style}
      triggerLabel={triggerLabel || `Account menu for ${name || 'user'}`}
      menuLabel={`${name || 'Account'} menu`}
      triggerStyle={{
        display: 'flex',
        alignItems: 'center',
        gap: theme.space[4],
        maxWidth: 220,
        padding: '5px 8px',
        borderRadius: theme.radius.md,
        background: 'transparent',
        border: 'none',
        transition: `background ${theme.motion.fast} ${theme.motion.easeOut}`,
      }}
      openTriggerStyle={{ background: theme.tealMist }}
    >
      {({ open }) => (
        <>
          <TriggerBody name={name} role={role} avatar={avatar} collapsed={collapsed} />
          <ChevronDown
            size={14}
            aria-hidden="true"
            color={theme.gray500}
            style={{ transform: open ? 'rotate(180deg)' : 'none', transition: `transform ${theme.motion.fast} ${theme.motion.easeOut}`, flexShrink: 0 }}
          />
        </>
      )}
    </ActionMenu>
  )
}

function TriggerBody({ name, role, avatar, collapsed }) {
  return (
    <>
      <Avatar name={name} src={avatar} size={32} />
      {!collapsed && (
        <span style={{ minWidth: 0, textAlign: 'left' }}>
          <span style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: theme.textDark, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {name}
          </span>
          {role && (
            <span style={{ display: 'block', fontSize: 10.5, fontWeight: 600, color: theme.textLight, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {role}
            </span>
          )}
        </span>
      )}
    </>
  )
}

export default UserMenu
