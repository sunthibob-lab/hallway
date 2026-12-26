// Types shared by the server and the browser client.

export type Presence = 'online' | 'idle' | 'dnd' | 'offline'
export type StatusPref = 'online' | 'dnd' | 'invisible'
export type ChannelKind = 'dm' | 'group_dm' | 'text' | 'voice'
export type Role = 'owner' | 'admin' | 'moderator' | 'member'

export const ROLE_RANK: Record<Role, number> = { member: 0, moderator: 1, admin: 2, owner: 3 }

export interface PublicUser {
  id: number
  username: string
  displayName: string
  avatar: string | null
  hue: number
}

export interface PresenceInfo {
  status: Presence
  /** ISO time, or null when the person hides it. */
  lastActive: string | null
}

export interface UserSettings {
  dmFrom: 'friends' | 'spaces'
  requestsFrom: 'everyone' | 'spaces' | 'nobody'
  readReceipts: boolean
  showTyping: boolean
  showLastActive: boolean
  filterLanguage: boolean
  hideIp: boolean
}

export const DEFAULT_SETTINGS: UserSettings = {
  dmFrom: 'friends',
  requestsFrom: 'everyone',
  readReceipts: true,
  showTyping: true,
  showLastActive: true,
  filterLanguage: true,
  hideIp: false,
}

export interface Me extends PublicUser {
  bio: string
  statusPref: StatusPref
  settings: UserSettings
  isAdmin: boolean
  createdAt: string
}

export interface UserProfile extends PublicUser {
  bio: string
  createdAt: string
  mutualSpaces: { id: number; name: string }[]
  mutualFriends: number
}

export interface FriendState {
  friends: number[]
  incoming: number[]
  outgoing: number[]
  blocked: number[]
}

export interface Attachment {
  id: string
  name: string
  mime: string
  size: number
  width: number | null
  height: number | null
}

export interface Reaction {
  emoji: string
  userIds: number[]
}

export interface CallMeta {
  seconds: number
  missed: boolean
}

export interface Message {
  id: number
  channelId: number
  authorId: number
  type: 'text' | 'call' | 'join' | 'leave' | 'rename'
  content: string
  meta: CallMeta | { name?: string } | null
  replyTo: { id: number; authorId: number; content: string } | null
  attachments: Attachment[]
  reactions: Reaction[]
  mentions: number[]
  createdAt: string
  editedAt: string | null
}

export interface Channel {
  id: number
  kind: ChannelKind
  spaceId: number | null
  name: string
  topic: string
  readOnly: boolean
  staffOnly: boolean
  ownerId: number | null
  position: number
  /** Only for dm and group_dm. */
  memberIds: number[]
  lastMessageAt: string | null
  unread: number
  mentions: number
  muted: boolean
}

export interface SpacePerms {
  invite: boolean
  upload: boolean
  voice: boolean
  video: boolean
}

export const DEFAULT_PERMS: SpacePerms = { invite: true, upload: true, voice: true, video: true }

export interface Space {
  id: number
  name: string
  description: string
  icon: string | null
  hue: number
  isPublic: boolean
  ownerId: number
  perms: SpacePerms
  myRole: Role
  timeoutUntil: string | null
  memberCount: number
  channels: Channel[]
}

export interface SpaceMember {
  userId: number
  role: Role
  joinedAt: string
  timeoutUntil: string | null
}

export interface Invite {
  code: string
  spaceId: number
  createdBy: number | null
  expiresAt: string
  maxUses: number | null
  uses: number
}

export interface InvitePreview {
  code: string
  space: { id: number; name: string; description: string; icon: string | null; hue: number; memberCount: number }
  expiresAt: string
  alreadyMember: boolean
}

export interface PublicSpace {
  id: number
  name: string
  description: string
  icon: string | null
  hue: number
  memberCount: number
  joined: boolean
}

export interface Report {
  id: number
  /** Null for space moderators: only Hallway admins see who sent a report. */
  reporterId: number | null
  targetId: number | null
  spaceId: number | null
  spaceName: string | null
  messageId: number | null
  channelId: number | null
  reason: string
  details: string
  snapshot: string
  status: 'open' | 'resolved' | 'dismissed'
  createdAt: string
  handledBy: number | null
}

export interface AuditEntry {
  id: number
  actorId: number | null
  action: string
  target: string
  createdAt: string
}

export interface CallParticipant {
  userId: number
  /** Changes every time the person (re)joins, so stale connections are ignored. */
  sid: string
  muted: boolean
  camera: boolean
  screen: boolean
  away: boolean
}

export interface CallState {
  channelId: number
  startedAt: string
  startedBy: number
  participants: CallParticipant[]
  ringing: number[]
}

export interface IceConfig {
  iceServers: { urls: string[]; username?: string; credential?: string }[]
  hasTurn: boolean
  forceRelay: boolean
}

export interface PublicConfig {
  signupsOpen: boolean
  signupCodeRequired: boolean
  uploads: boolean
  maxUploadMb: number
  screenShare: boolean
  publicSpaces: boolean
  maxCallSize: number
  minAge: number
}

export interface Bootstrap {
  me: Me
  users: PublicUser[]
  presence: Record<number, PresenceInfo>
  friends: FriendState
  dms: Channel[]
  spaces: Space[]
  calls: CallState[]
  config: PublicConfig
}

export interface MessagePage {
  messages: Message[]
  users: PublicUser[]
  hasOlder: boolean
  hasNewer: boolean
  /** Read positions of other people, only for direct and group chats. */
  reads?: Record<number, number>
}

export interface JoinResult {
  call: CallState
  sid: string
  ice: IceConfig
}

export type Ack<T> = (res: { ok: true; data: T } | { ok: false; error: string }) => void

/** WebRTC data passed between two people in the same call. */
export type SignalData =
  | { type: 'offer' | 'answer'; sdp: string }
  | { type: 'ice'; candidate: unknown }
  | { type: 'restart' }
  | { type: 'want-video'; want: boolean }

export interface ServerEvents {
  /** Sent once the server has finished subscribing this tab to its conversations. */
  ready: () => void
  'message:new': (e: { message: Message; user: PublicUser; nonce?: string }) => void
  'message:update': (e: { message: Message }) => void
  'message:delete': (e: { id: number; channelId: number }) => void
  reaction: (e: { channelId: number; messageId: number; emoji: string; userId: number; on: boolean }) => void
  typing: (e: { channelId: number; userId: number }) => void
  read: (e: { channelId: number; userId: number; messageId: number }) => void
  presence: (e: { userId: number } & PresenceInfo) => void
  'user:update': (e: PublicUser) => void
  me: (e: Me) => void
  friends: (e: { state: FriendState; users: PublicUser[]; presence: Record<number, PresenceInfo>; note?: { kind: 'request' | 'accepted'; userId: number } }) => void
  'dm:changed': (e: { channelId: number }) => void
  'dm:remove': (e: { channelId: number }) => void
  'space:changed': (e: { spaceId: number }) => void
  'space:remove': (e: { spaceId: number; reason: 'left' | 'kicked' | 'banned' | 'deleted' }) => void
  'space:members': (e: { spaceId: number }) => void
  'report:new': (e: { spaceId: number | null }) => void
  'session:ended': (e: { reason: string }) => void
  'call:state': (e: CallState) => void
  'call:end': (e: { channelId: number; reason: 'ended' | 'declined' | 'no-answer' }) => void
  'call:ring': (e: { channelId: number; from: PublicUser; video: boolean }) => void
  'call:ring-stop': (e: { channelId: number }) => void
  'call:signal': (e: { channelId: number; from: number; fromSid: string; toSid: string; data: SignalData }) => void
  'call:removed': (e: { channelId: number; reason: 'moved' | 'kicked' | 'lost' }) => void
}

export interface ClientEvents {
  typing: (e: { channelId: number }) => void
  idle: (idle: boolean) => void
  latency: (ack: () => void) => void
  'call:join': (e: { channelId: number; camera: boolean; muted: boolean; ring: boolean }, ack: Ack<JoinResult>) => void
  'call:resume': (e: { channelId: number; sid: string }, ack: Ack<{ call: CallState }>) => void
  'call:leave': () => void
  'call:decline': (e: { channelId: number }) => void
  'call:update': (e: { muted?: boolean; camera?: boolean; screen?: boolean }) => void
  'call:signal': (e: { to: number; toSid: string; data: SignalData }) => void
  'call:kick': (e: { userId: number }) => void
}
