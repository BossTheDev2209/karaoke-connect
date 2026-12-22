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
  /** This player removes vocals itself, so searches in the room should return originals. */
  vocalRemoval?: boolean;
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
}

export interface LyricWord {
  time: number;
  /** Raw text, including the space after it when there is one. */
  text: string;
  end?: number;
}

export interface LyricLine {
  time: number;
  text: string;
  romanization?: string;
  words?: LyricWord[];
  /** Where singing stops, when the source says. */
  end?: number;
}

export interface PlaybackState {
  isPlaying: boolean;
  currentTime: number;
  currentSongIndex: number;
  lastUpdate: number;
}

export interface PlayerCommand {
  action: 'seek_to' | 'cinema' | 'lyrics';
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
};
