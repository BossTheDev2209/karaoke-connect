import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Plus, X, Loader2, Music, User, ArrowLeft, Mic2, Check, Mic } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { YouTubeSearchResult, YouTubeChannel, Song } from '@/types/karaoke';
import { cn } from '@/lib/utils';
import { useTheme } from '@/contexts/ThemeContext';
import { toast } from '@/hooks/use-toast';
import { parsePlaylistLink } from '@/lib/playlistImport';
import { finalTranscriptFromSpeechEvent, type SpeechResultEventLike } from '@/lib/voiceSearch';

interface SpeechRecognitionErrorLike extends Event {
  error?: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

interface SongSearchProps {
  onAddSong: (song: Song) => void;
  userId: string;
  resultsPlacement?: 'popover' | 'inline';
  fill?: boolean;
  voiceSearch?: boolean;
  /** The player removes vocals itself, so look for the original recording. */
  originals?: boolean;
  /** A pasted playlist link goes here instead of being searched for. */
  onPlaylistLink?: (url: string) => void;
}

type SearchTab = 'songs' | 'artists';

export const SongSearch: React.FC<SongSearchProps> = ({
  onAddSong,
  userId,
  resultsPlacement = 'popover',
  fill = false,
  voiceSearch = false,
  originals = false,
  onPlaylistLink,
}) => {
  const { karaokeFilter, setKaraokeFilter } = useTheme();
  const filterMode = originals ? 'vocalsRemoved' : 'normal';
  const karaokeOn = karaokeFilter[filterMode];
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<YouTubeSearchResult[]>([]);
  const [channels, setChannels] = useState<YouTubeChannel[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<SearchTab>('songs');
  const [selectedChannel, setSelectedChannel] = useState<YouTubeChannel | null>(null);
  const [channelVideos, setChannelVideos] = useState<YouTubeSearchResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [addedVideoIds, setAddedVideoIds] = useState<Set<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const voiceErrorToastShownRef = useRef(false);
  const addedTimersRef = useRef<Record<string, number>>({});
  const speechRecognitionCtor = useMemo<SpeechRecognitionConstructor | null>(() => {
    if (typeof window === 'undefined') return null;
    return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
  }, []);
  const canUseVoiceSearch = voiceSearch && speechRecognitionCtor !== null;

  const handleSearch = async (searchQuery = query) => {
    const trimmedQuery = searchQuery.trim();
    if (!trimmedQuery) return;
    if (onPlaylistLink && parsePlaylistLink(trimmedQuery)) {
      onPlaylistLink(trimmedQuery);
      setQuery('');
      return;
    }

    setAddedVideoIds(new Set());
    setIsLoading(true);
    setError(null);
    setHasSearched(true);
    setIsOpen(true);
    setSelectedChannel(null);
    setChannelVideos([]);
    
    try {
      if (activeTab === 'songs') {
        // The edge function biases the query and re-ranks known karaoke
        // providers to the top when the karaoke flag is set.
        const { data, error } = await supabase.functions.invoke('youtube-search', {
          body: { query: trimmedQuery, type: 'video', karaoke: karaokeOn },
        });
        if (error) throw error;
        setResults(data.results || []);
        setChannels([]);
      } else {
        const { data, error } = await supabase.functions.invoke('youtube-search', {
          body: { query: trimmedQuery, type: 'channel' },
        });
        if (error) throw error;
        setChannels(data.channels || []);
        setResults([]);
      }
    } catch (err) {
      console.error('Search error:', err);
      setResults([]);
      setChannels([]);
      setError("Couldn't load results. Check your connection and try again.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleVoiceSearch = () => {
    if (!speechRecognitionCtor) return;

    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const recognition = new speechRecognitionCtor();
    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      const transcript = finalTranscriptFromSpeechEvent(event);
      if (transcript) {
        setQuery(transcript);
        void handleSearch(transcript);
      }
      recognition.stop();
    };
    recognition.onerror = (event) => {
      setIsListening(false);
      if (
        (event.error === 'not-allowed' || event.error === 'service-not-allowed') &&
        !voiceErrorToastShownRef.current
      ) {
        voiceErrorToastShownRef.current = true;
        toast({ title: 'Mic blocked', description: 'Allow microphone access to use voice search.' });
      }
    };
    recognition.onend = () => {
      setIsListening(false);
      if (recognitionRef.current === recognition) recognitionRef.current = null;
    };

    try {
      recognitionRef.current = recognition;
      recognition.start();
      setIsListening(true);
    } catch (err) {
      console.error('Voice search start error:', err);
      recognitionRef.current = null;
      setIsListening(false);
      if (!voiceErrorToastShownRef.current) {
        voiceErrorToastShownRef.current = true;
        toast({ title: 'Voice search unavailable', description: 'Try typing the search instead.' });
      }
    }
  };

  const handleSelectChannel = async (channel: YouTubeChannel) => {
    setIsLoading(true);
    setSelectedChannel(channel);
    
    try {
      const { data, error } = await supabase.functions.invoke('youtube-search', {
        body: { channelId: channel.channelId },
      });
      if (error) throw error;
      setChannelVideos(data.results || []);
    } catch (err) {
      console.error('Error fetching channel videos:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleBackToChannels = () => {
    setSelectedChannel(null);
    setChannelVideos([]);
  };

  const handleAddSong = (result: YouTubeSearchResult) => {
    const song: Song = {
      id: crypto.randomUUID(),
      videoId: result.videoId,
      title: result.title,
      artist: result.channelTitle,
      thumbnail: result.thumbnail,
      duration: result.duration,
      addedBy: userId,
    };
    onAddSong(song);

    setAddedVideoIds((current) => {
      const next = new Set(current);
      next.add(result.videoId);
      return next;
    });
    if (addedTimersRef.current[result.videoId] !== undefined) {
      window.clearTimeout(addedTimersRef.current[result.videoId]);
    }
    addedTimersRef.current[result.videoId] = window.setTimeout(() => {
      setAddedVideoIds((current) => {
        const next = new Set(current);
        next.delete(result.videoId);
        return next;
      });
      delete addedTimersRef.current[result.videoId];
    }, 3000);
    // Results stay open so more songs can be added; the room offers Undo.
  };

  const handleClose = () => {
    setIsOpen(false);
    setSelectedChannel(null);
    setChannelVideos([]);
    setQuery('');
    setResults([]);
    setChannels([]);
    setError(null);
    setHasSearched(false);
    setAddedVideoIds(new Set());
  };

  const handleTabChange = (tab: SearchTab) => {
    setActiveTab(tab);
    setResults([]);
    setChannels([]);
    setSelectedChannel(null);
    setChannelVideos([]);
    setError(null);
    setHasSearched(false);
  };

  const videosToShow = selectedChannel ? channelVideos : results;
  const hasResults = activeTab === 'songs' 
    ? videosToShow.length > 0 
    : (selectedChannel ? channelVideos.length > 0 : channels.length > 0);
  const showResults = isOpen && (hasResults || isLoading || error !== null || hasSearched);
  // In the room panel, open results take the queue's place (see [data-search-open] in index.css).
  const ownsPanel = showResults && resultsPlacement === 'inline' && !fill;

  useEffect(() => {
    const addedTimers = addedTimersRef.current;
    return () => {
      const recognition = recognitionRef.current;
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        recognition.abort?.();
      }
      Object.values(addedTimers).forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  return (
    <div
      className={cn('relative', (fill || ownsPanel) && 'flex min-h-0 flex-1 flex-col')}
      data-search-open={ownsPanel ? '' : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !showResults) return;
        handleClose();
        inputRef.current?.focus();
      }}
    >
      <div className={cn(fill && 'sticky top-0 z-10 shrink-0 bg-[hsl(var(--surface))] pb-2')}>
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={inputRef}
              aria-label={activeTab === 'songs' ? 'Search songs' : 'Search artists'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
              placeholder={activeTab === 'songs' ? "Search for songs..." : "Search for artists..."}
              enterKeyHint="search"
              inputMode="search"
              className="rounded-xl border-border bg-background/55 pl-10 text-base md:text-base"
            />
          </div>
          {canUseVoiceSearch && (
            <Button
              type="button"
              variant={isListening ? 'secondary' : 'outline'}
              size="icon"
              onClick={handleVoiceSearch}
              className="h-11 w-11 shrink-0 rounded-xl"
              aria-label={isListening ? 'Stop voice search' : 'Start voice search'}
              aria-pressed={isListening}
              title={isListening ? 'Stop voice search' : 'Start voice search'}
            >
              <Mic className={cn('h-4 w-4', isListening && 'text-primary motion-safe:animate-pulse')} />
            </Button>
          )}
          <Button
            onClick={() => handleSearch()}
            disabled={isLoading}
            className="h-11 shrink-0"
          >
            {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Search'}
          </Button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 mt-2">
          <button
            onClick={() => handleTabChange('songs')}
            aria-pressed={activeTab === 'songs'}
            className={cn(
              'flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
              activeTab === 'songs'
                ? 'border-white/25 bg-white/10 text-foreground'
                : 'border-border bg-transparent text-muted-foreground hover:bg-[hsl(var(--surface)/0.7)] hover:text-foreground'
            )}
          >
            <Music className="w-3.5 h-3.5" />
            Songs
          </button>
          <button
            onClick={() => handleTabChange('artists')}
            aria-pressed={activeTab === 'artists'}
            className={cn(
              'flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
              activeTab === 'artists'
                ? 'border-white/25 bg-white/10 text-foreground'
                : 'border-border bg-transparent text-muted-foreground hover:bg-[hsl(var(--surface)/0.7)] hover:text-foreground'
            )}
          >
            <User className="w-3.5 h-3.5" />
            Artists
          </button>
          <button
            onClick={() => setKaraokeFilter(filterMode, !karaokeOn)}
            aria-pressed={karaokeOn}
            title="Surface karaoke / instrumental versions first"
            className={cn(
              'ml-auto flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
              karaokeOn
                ? 'border-foreground/60 bg-white/10 text-foreground'
                : 'border-border bg-transparent text-muted-foreground hover:bg-[hsl(var(--surface)/0.7)] hover:text-foreground'
            )}
          >
            {karaokeOn ? <Check className="w-3.5 h-3.5" /> : <Mic2 className="w-3.5 h-3.5" />}
            Karaoke
          </button>
        </div>
      </div>

      {showResults && (
        <div className={cn(
          'scrollbar-karaoke z-50 mt-2 overflow-x-hidden overflow-y-auto pr-1',
          !ownsPanel && 'rounded-xl border border-white/10 bg-[hsl(var(--surface))] shadow-2xl',
          fill || ownsPanel ? 'min-h-0 flex-1' : 'max-h-96',
          resultsPlacement === 'popover' && !fill && 'absolute left-0 right-0 top-full'
        )}>
          <div className="flex items-center justify-between gap-2 border-b border-border pb-1">
            {selectedChannel ? (
              <Button variant="ghost" size="sm" onClick={handleBackToChannels} className="text-muted-foreground">
                <ArrowLeft className="w-4 h-4" />
                Back to artists
              </Button>
            ) : ownsPanel ? (
              <Button variant="ghost" size="sm" onClick={handleClose}>
                <ArrowLeft className="w-4 h-4" />
                Back to queue
              </Button>
            ) : (
              <span className="px-2 text-sm text-muted-foreground">
                {activeTab === 'songs' ? `${results.length} songs` : `${channels.length} artists`}
              </span>
            )}
            {ownsPanel && !selectedChannel ? (
              <span className="px-2 text-sm text-muted-foreground">
                {activeTab === 'songs' ? `${results.length} songs` : `${channels.length} artists`}
              </span>
            ) : (
              <Button variant="ghost" size="icon" onClick={handleClose} aria-label="Close results">
                <X className="w-4 h-4" />
              </Button>
            )}
          </div>

          {/* Channel Profile Header */}
          {selectedChannel && (
            <div className="p-3 border-b border-border flex items-center gap-3 bg-muted/30">
              <img
                src={selectedChannel.thumbnail}
                alt={selectedChannel.title}
                className="w-12 h-12 rounded-full object-cover"
              />
              <div>
                <p className="font-semibold">{selectedChannel.title}</p>
                <p className="text-xs text-muted-foreground">
                  {selectedChannel.subscriberCount} subscribers • {selectedChannel.videoCount} videos
                </p>
              </div>
            </div>
          )}

          <div className="p-2 space-y-1">
            {isLoading && !selectedChannel && (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
              </div>
            )}
            {!isLoading && error && (
              <div className="px-3 py-6 text-center text-sm text-destructive">{error}</div>
            )}
            {!isLoading && !error && hasSearched && !hasResults && (
              <div className="px-3 py-6 text-center text-sm text-muted-foreground">No matches found.</div>
            )}
            {/* Show channels list */}
            {activeTab === 'artists' && !selectedChannel && channels.map((channel) => (
              <button
                key={channel.channelId}
                onClick={() => handleSelectChannel(channel)}
                className={cn(
                  'w-full flex items-center gap-3 p-2 rounded-lg transition-colors',
                  'hover:bg-muted/50 text-left group'
                )}
              >
                <img
                  src={channel.thumbnail}
                  alt={channel.title}
                  className="w-12 h-12 rounded-full object-cover"
                  loading="lazy"
                  decoding="async"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{channel.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {channel.subscriberCount} subscribers
                  </p>
                  {channel.description && (
                    <p className="text-xs text-muted-foreground truncate mt-0.5">
                      {channel.description}
                    </p>
                  )}
                </div>
                <Music className="w-5 h-5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
              </button>
            ))}

            {/* Show videos (either search results or channel videos) */}
            {(activeTab === 'songs' || selectedChannel) && videosToShow.map((result) => {
              const isAdded = addedVideoIds.has(result.videoId);

              return (
                <button
                  key={result.videoId}
                  onClick={() => handleAddSong(result)}
                  aria-label={isAdded ? `Added ${result.title}. Add again` : `Add ${result.title} to queue`}
                  className={cn(
                    'w-full flex items-center gap-3 p-2 rounded-lg transition-colors',
                    'hover:bg-muted/50 text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
                  )}
                >
                  <img
                    src={result.thumbnail}
                    alt=""
                    className="w-16 h-12 shrink-0 object-cover rounded"
                    loading="lazy"
                    decoding="async"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium leading-snug line-clamp-2 break-words" title={result.title}>{result.title}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {result.channelTitle}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground font-mono">
                      {result.duration}
                    </span>
                    {isAdded ? (
                      <span className="flex items-center gap-1 text-xs font-semibold text-[hsl(var(--success))]">
                        <Check className="w-5 h-5" />
                        Added
                      </span>
                    ) : (
                      <Plus className="w-5 h-5 text-[hsl(var(--success))] opacity-60 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none" />
                    )}
                  </div>
                </button>
              );
            })}

            {/* Loading state for channel videos */}
            {isLoading && selectedChannel && (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
