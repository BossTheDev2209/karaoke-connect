export type RoomMode = 'free-sing' | 'team-battle';
export type BattleFormat = '1v1' | '2v2' | '3v3' | '4v4' | '5v5';
export type RoomRole = 'player' | 'remote';

export interface User {
  id: string;
  nickname: string;
  avatarId: string;
  customAvatarNormal?: string;
  customAvatarSpeaking?: string;
  isSpeaking: boolean;
  audioLevel?: number;
  role?: RoomRole;
  joinedAt?: number;
  hasAuthoritativeState?: boolean;
  /** Clock preference only. Grants no permissions. */
  roomCreator?: boolean;
  clockQuality?: import('@/lib/clockQuality').ClockQuality;
  /** This player removes vocals itself, so searches in the room should return originals. */
  vocalRemoval?: boolean;
  stage?: StageState;
  team?: 'left' | 'right';
  score?: number;
  discordId?: string;
  discordUsername?: string;
  discordAvatar?: string;
  eqSettings?: number[]; // dB values for 10 bands
}

export interface AvatarConfig {
  bodyColor: string;
  hairStyle: 'short' | 'long' | 'spiky' | 'curly' | 'bald' | 'ponytail';
  hairColor: string;
  accessory: 'none' | 'glasses' | 'headphones' | 'hat' | 'bow' | 'crown';
}

export interface Song {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  thumbnail: string;
  duration: string;
  addedBy: string;
  /** Stamped when the song enters the queue: the user id does not survive the singer leaving. */
  addedByName?: string;
  /** Someone in the room said whether this video has a singer. Missing: the title and channel decide. */
  hasVocals?: boolean;
  /** Seconds the lyrics start later in this video than in the song they were timed to (a karaoke intro). Shared by the room. */
  lyricOffset?: number;
  /** The room looks at the lyrics' own timing for now; the synced one is kept. */
  originalTiming?: boolean;
  /** Lyrics someone in the room chose by hand; every device loads the same ones. */
  lyricPick?: LyricPick;
}

/** An LRCLIB entry, or a provider search with exact names. `at` tells a repeated choice from the old one. */
export interface LyricPick {
  at: number;
  lrclibId?: number;
  provider?: string;
  title?: string;
  artist?: string;
}

export interface LyricWord {
  time: number;
  /** Raw text, including the space after it when there is one. */
  text: string;
  end?: number;
}

/** Singers are numbered in the order they come in; 'all' is everyone together. */
export type Voice = number | 'all';

export interface LyricLine {
  time: number;
  text: string;
  romanization?: string;
  words?: LyricWord[];
  /** Where singing stops, when the source says. */
  end?: number;
  /** Only set when the song has more than one singer. */
  voice?: Voice;
}

export interface PlaybackState {
  isPlaying: boolean;
  currentTime: number;
  currentSongIndex: number;
  lastUpdate: number;
  /** Which song `currentSongIndex` meant when it was sent, so a reorder cannot change the song. */
  songAt?: { id: string; index: number };
  /** Off: the room stops after each song. Missing (older clients) means on. */
  autoNext?: boolean;
}

/** What the screen that plays is really showing, shared through presence for the remotes. */
export interface StageState {
  cinema: boolean;
  lyrics: boolean;
  volume: number;
  muted: boolean;
}

export interface PlayerCommand {
  action: 'seek_to' | 'cinema' | 'lyrics' | 'volume';
  value?: number | boolean;
}

export interface RoomSnapshot {
  code: string;
  queue: Song[];
  playback: PlaybackState;
}

export interface Room {
  code: string;
  users: User[];
  queue: Song[];
  playbackState: PlaybackState;
  mode: RoomMode;
  battleFormat?: BattleFormat;
}

export interface YouTubeSearchResult {
  videoId: string;
  title: string;
  channelTitle: string;
  channelId?: string;
  thumbnail: string;
  duration: string;
  /** Missing when YouTube did not say. */
  views?: number;
}

export interface YouTubeChannel {
  channelId: string;
  title: string;
  description: string;
  thumbnail: string;
  subscriberCount: string;
  videoCount: string;
}

export interface VoteKick {
  targetUserId: string;
  initiatorId: string;
  votes: Set<string>;
  createdAt: number;
}

export type RealtimePayload = {
  type: 
    | 'playback_update' 
    | 'queue_update' 
    | 'speaking_update' 
    | 'sync_request' 
    | 'vote_kick_start' 
    | 'vote_kick_vote' 
    | 'kick_user'
    | 'mode_vote_start'
    | 'mode_vote_cast'
    | 'mode_update'
    | 'team_update'
    | 'player_command';
  payload: unknown;
  senderId?: string;
  /** Periodic clock anchor or sync response. User commands remain independent. */
  clockAnchor?: boolean;
  /** On `queue_update`: the playback that goes with this queue, so both apply at once. */
  playback?: PlaybackState;
};
