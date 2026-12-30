import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, Plus, X, Loader2, Music, User, ArrowLeft, Clapperboard, Guitar, Check, Mic } from 'lucide-react';
import { createLiveSearch } from '@/lib/liveSearch';
import { rankByViews } from '../../supabase/functions/youtube-search/viewRank';
import { mvScore } from '../../supabase/functions/youtube-search/mvRank';
import { karaokeScore } from '../../supabase/functions/youtube-search/karaokeRank';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { YouTubeSearchResult, YouTubeChannel, Song } from '@/types/karaoke';
import { cn } from '@/lib/utils';
import { strings, useT } from '@/lib/i18n';
import { useTheme } from '@/contexts/ThemeContext';
import { toast } from '@/hooks/use-toast';
import { YouTubeIcon } from '@/components/YouTubeIcon';
import { isSearchLimit, searchLimitEnds } from '@/lib/searchLimit';
import { findPlaylistLink, linkProblem } from '@/lib/playlistImport';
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
  onPlaylistLink?: (url: string) => boolean;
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
  const t = useT();
  const { karaokeFilter, setKaraokeFilter } = useTheme();
  const filterMode = originals ? 'vocalsRemoved' : 'normal';
  const [mvOn, setMvOn] = useState(false);
  const karaokeOn = karaokeFilter[filterMode] && !mvOn;
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<YouTubeSearchResult[]>([]);
  const [channels, setChannels] = useState<YouTubeChannel[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<SearchTab>('songs');
  const [selectedChannel, setSelectedChannel] = useState<YouTubeChannel | null>(null);
  const [channelQuery, setChannelQuery] = useState('');
  const [channelVideos, setChannelVideos] = useState<YouTubeSearchResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [addedVideoIds, setAddedVideoIds] = useState<Set<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const [live] = useState(createLiveSearch);
  const composing = useRef(false);
  const [mostViewed, setMostViewed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const voiceErrorToastShownRef = useRef(false);
  const addedTimersRef = useRef<Record<string, number>>({});
  const speechRecognitionCtor = useMemo<SpeechRecognitionConstructor | null>(() => {
    if (typeof window === 'undefined') return null;
    return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
  }, []);
  const canUseVoiceSearch = voiceSearch && speechRecognitionCtor !== null;

  const inputValue = selectedChannel ? channelQuery : query;
  const channelLabel = selectedChannel && t.songSearch.searchChannel(selectedChannel.title);

  const handleSearch = async (searchQuery = inputValue, {
    tab = activeTab, mv = mvOn, karaoke = karaokeOn, channel = selectedChannel,
  }: { tab?: SearchTab; mv?: boolean; karaoke?: boolean; channel?: YouTubeChannel } = {}) => {
    const signal = live.start();
    setIsLoading(false);
    const trimmedQuery = searchQuery.trim();
    if (!trimmedQuery && !channel) return;
    if (!channel && onPlaylistLink) {
      const link = findPlaylistLink(trimmedQuery);
      if (link) {
        if (onPlaylistLink(link)) setQuery('');
        return;
      }
      // A link to one video is still worth searching for, even inside a mix.
      const problem = !/[?&]v=|youtu\.be\//.test(trimmedQuery) && linkProblem(trimmedQuery);
      if (problem) {
        toast({ title: strings().playlist.linkProblem[problem], variant: 'destructive' });
        return;
      }
    }

    listRef.current?.scrollTo(0, 0);
    setAddedVideoIds(new Set());
    setIsLoading(true);
    setError(null);
    setHasSearched(true);
    setResults([]);
    if (!channel) setChannels([]);
    setIsOpen(true);
    setChannelVideos([]);
    
    try {
      if (channel) {
        const { data, error } = await supabase.functions.invoke('youtube-search', {
          signal,
          body: { channelId: channel.channelId, query: trimmedQuery },
        });
        if (signal.aborted) return;
        if (error) throw error;
        setChannelVideos(data.results || []);
      } else if (tab === 'songs') {
        // The edge function biases the query and re-ranks known karaoke
        // providers to the top when the karaoke flag is set.
        const { data, error } = await supabase.functions.invoke('youtube-search', {
          signal,
          body: { query: trimmedQuery, type: 'video', karaoke: karaoke && !mv, mv },
        });
        if (signal.aborted) return;
        if (error) throw error;
        // Rank locally too so older edge functions give the same order.
        const videos: YouTubeSearchResult[] = data.results || [];
        setResults(rankByViews(videos, trimmedQuery, (video) => {
          if (mv) {
            const durationSec = video.duration?.split(':').reduce((total, part) => total * 60 + Number(part), 0);
            return Math.sign(Math.trunc(mvScore({ ...video, durationSec })));
          }
          return karaoke ? Number(karaokeScore({ ...video }) > 0) : 0;
        }));
        setChannels([]);
      } else {
        const { data, error } = await supabase.functions.invoke('youtube-search', {
          signal,
          body: { query: trimmedQuery, type: 'channel' },
        });
        if (signal.aborted) return;
        if (error) throw error;
        setChannels(data.channels || []);
        setResults([]);
      }
    } catch (err) {
      if (signal.aborted) return;
      console.error('Search error:', err);
      setResults([]);
      if (!channel) setChannels([]);
      const words = strings().songSearch;
      const limit = await isSearchLimit(err);
      if (signal.aborted) return;
      const text = limit ? words.limitHelp(searchLimitEnds(Date.now())) : words.failed;
      setError(text);
      if (limit) toast({ title: <span className="flex items-center gap-2"><YouTubeIcon />{words.limit}</span>, description: text });
    } finally {
      if (!signal.aborted) setIsLoading(false);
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
        if (selectedChannel) setChannelQuery(transcript);
        else setQuery(transcript);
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
        toast({ title: strings().songSearch.micBlocked, description: strings().songSearch.micAllow });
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
        toast({ title: strings().songSearch.voiceUnavailable, description: strings().songSearch.typeInstead });
      }
    }
  };

  const handleSelectChannel = (channel: YouTubeChannel) => {
    setSelectedChannel(channel);
    setChannelQuery('');
    void handleSearch('', { channel });
    inputRef.current?.focus();
  };

  const handleBackToChannels = () => {
    live.cancel();
    setIsLoading(false);
    setError(null);
    setSelectedChannel(null);
    setChannelQuery('');
    setChannelVideos([]);
    listRef.current?.scrollTo(0, 0);
    inputRef.current?.focus();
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

  const handleClose = useCallback(() => {
    live.cancel();
    setIsLoading(false);
    setIsOpen(false);
    setSelectedChannel(null);
    setChannelVideos([]);
    setQuery('');
    setResults([]);
    setChannels([]);
    setError(null);
    setHasSearched(false);
    setAddedVideoIds(new Set());
  }, [live]);

  const editQuery = (value: string) => {
    if (selectedChannel) {
      setChannelQuery(value);
      live.cancel();
      setError(null);
      setChannelVideos([]);
      setIsLoading(true);
      if (!composing.current) live.schedule(() => void handleSearch(value));
      return;
    }
    setQuery(value);
    if (!value.trim()) return handleClose();
    live.cancel();
    setIsLoading(false);
    setError(null);
    // Pasted links can start an import. Only submit those explicitly.
    if (composing.current || value.trim().length < 2 || /https?:\/\/|youtu\.be|youtube\.com/i.test(value)
      || findPlaylistLink(value) || linkProblem(value)) {
      setIsOpen(false);
      return;
    }
    if (isOpen) {
      setIsLoading(true);
      setResults([]);
      setChannels([]);
      setSelectedChannel(null);
      setChannelVideos([]);
    }
    live.schedule(() => void handleSearch(value));
  };

  const changeFilter = (mv: boolean, karaoke: boolean) => {
    setMvOn(mv);
    if (!mv) setKaraokeFilter(filterMode, karaoke);
    if (activeTab === 'songs' && query.trim() && !findPlaylistLink(query) && !linkProblem(query)) {
      void handleSearch(query, { mv, karaoke });
    }
  };

  const handleTabChange = (tab: SearchTab) => {
    setActiveTab(tab);
    setResults([]);
    setChannels([]);
    setSelectedChannel(null);
    setChannelVideos([]);
    void handleSearch(query, { tab });
  };

  const videos = selectedChannel ? channelVideos : results;
  const videosToShow = useMemo(() => mostViewed ? rankByViews(videos, '') : videos, [videos, mostViewed]);
  const hasResults = activeTab === 'songs' 
    ? videosToShow.length > 0 
    : (selectedChannel ? channelVideos.length > 0 : channels.length > 0);
  const showResults = isOpen && (hasResults || isLoading || error || hasSearched);
  // In the room panel, open results take the queue's place (see [data-search-open] in index.css).
  const ownsPanel = showResults && resultsPlacement === 'inline' && !fill;

  useEffect(() => {
    const addedTimers = addedTimersRef.current;
    return () => {
      live.cancel();
      const recognition = recognitionRef.current;
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        recognition.abort?.();
      }
      Object.values(addedTimers).forEach((timer) => window.clearTimeout(timer));
    };
  }, [live]);

  const rootRef = useRef<HTMLDivElement>(null);
  // Closing from a button removes it, so focus goes to the search field; not on touch, where that opens the keyboard.
  const backFromResults = () => {
    handleClose();
    if (!window.matchMedia('(pointer: coarse)').matches) inputRef.current?.focus();
  };

  // Escape closes the results before the sheet around them. A window capture listener runs before
  // the sheet's own (on the document), which a React handler cannot.
  useEffect(() => {
    if (!showResults) return;
    const onEscape = (e: KeyboardEvent) => {
      const root = rootRef.current;
      const target = e.target as Element;
      if (e.key !== 'Escape' || !root) return;
      if (!root.contains(target) && !target.closest?.('[role="dialog"]')?.contains(root)) return;
      e.preventDefault();
      e.stopPropagation();
      handleClose();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [showResults, handleClose]);

  return (
    <div
      ref={rootRef}
      className={cn('relative', (fill || ownsPanel) && 'flex min-h-0 flex-1 flex-col')}
      data-search-open={ownsPanel ? '' : undefined}
      data-results-open={showResults ? '' : undefined}
    >
      <div className={cn(fill && 'sticky top-0 z-10 shrink-0 bg-surface pb-2')}>
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Input
              ref={inputRef}
              aria-label={channelLabel || (activeTab === 'songs' ? t.songSearch.songsLabel : t.songSearch.artistsLabel)}
              value={inputValue}
              onChange={(e) => editQuery(e.target.value)}
              onCompositionStart={() => { composing.current = true; live.cancel(); setIsLoading(false); }}
              onCompositionEnd={(e) => { composing.current = false; editQuery(e.currentTarget.value); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && !composing.current) void handleSearch();
                if (e.key === 'Escape') handleClose();
              }}
              placeholder={channelLabel || (activeTab === 'songs' ? t.songSearch.songsPlaceholder : t.songSearch.artistsPlaceholder)}
              enterKeyHint="search"
              inputMode="search"
              className="h-12 rounded-control border-border bg-background/60 pl-4 pr-14 text-base md:text-base"
            />
            <Button
              size="icon"
              variant={inputValue.trim() ? 'default' : 'ghost'}
              onClick={() => (inputValue.trim() ? handleSearch() : inputRef.current?.focus())}
              disabled={isLoading}
              aria-label={t.search}
              className="absolute right-0.5 top-0.5"
            >
              {isLoading ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Search />}
            </Button>
          </div>
          {canUseVoiceSearch && (
            <Button
              type="button"
              variant={isListening ? 'secondary' : 'outline'}
              size="icon"
              onClick={handleVoiceSearch}
              className="h-12 w-12 shrink-0 rounded-control"
              aria-label={isListening ? t.songSearch.stopVoice : t.songSearch.startVoice}
              aria-pressed={isListening}
              title={isListening ? t.songSearch.stopVoice : t.songSearch.startVoice}
            >
              <Mic className={cn('h-4 w-4', isListening && 'text-primary motion-safe:animate-pulse')} />
            </Button>
          )}
        </div>
        {/* what kind of video to look for; one at a time */}
        {!selectedChannel && <div className="mt-2 flex gap-2">
          {([
            { on: karaokeOn, Icon: Guitar, label: t.songSearch.instrumental, hint: t.songSearch.instrumentalHint, toggle: () => changeFilter(false, !karaokeOn) },
            { on: mvOn, Icon: Clapperboard, label: t.songSearch.mv, hint: t.songSearch.mvHint, toggle: () => changeFilter(!mvOn, mvOn && karaokeFilter[filterMode]) },
          ]).map(({ on, Icon, label, hint, toggle }) => (
            <button
              key={label}
              type="button"
              onClick={toggle}
              aria-pressed={on}
              title={hint}
              className={cn(
                'flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-control border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                on
                  ? 'border-foreground/60 bg-wash text-foreground'
                  : 'border-border bg-transparent text-muted-foreground hover:text-foreground'
              )}
            >
              {on ? <Check className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}
              {label}
            </button>
          ))}
        </div>}
      </div>

      {showResults && (
        <div ref={listRef} className={cn(
          'scrollbar-karaoke z-50 mt-2 overflow-x-hidden overflow-y-auto pr-1',
          !ownsPanel && 'rounded-card border border-line bg-surface shadow-float',
          fill || ownsPanel ? 'min-h-0 flex-1' : 'max-h-96',
          resultsPlacement === 'popover' && !fill && 'absolute left-0 right-0 top-full'
        )}>
          <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
            {selectedChannel ? (
              <Button variant="ghost" size="sm" onClick={handleBackToChannels} className="text-muted-foreground">
                <ArrowLeft className="w-4 h-4" />
                {t.songSearch.backToArtists}
              </Button>
            ) : (
              <>
                {ownsPanel && (
                  <Button variant="ghost" size="icon" onClick={backFromResults} aria-label={t.songSearch.backToQueue} title={t.songSearch.backToQueue}>
                    <ArrowLeft />
                  </Button>
                )}
                <Segmented<SearchTab>
                  label={t.songSearch.resultsKind}
                  value={activeTab}
                  options={[{ value: 'songs', label: t.songSearch.songsTab }, { value: 'artists', label: t.songSearch.artistsTab }]}
                  onChange={handleTabChange}
                  className="flex-1"
                />
              </>
            )}
            {(!ownsPanel || selectedChannel) && (
              <Button variant="ghost" size="icon" onClick={backFromResults} aria-label={t.songSearch.closeResults}>
                <X className="w-4 h-4" />
              </Button>
            )}
          </div>

          {videos.length > 1 && (
            <div className="flex justify-end px-2 pt-2">
              <Button type="button" size="sm" variant={mostViewed ? 'secondary' : 'ghost'}
                aria-pressed={mostViewed} onClick={() => setMostViewed(!mostViewed)}>
                {mostViewed && <Check className="size-4" />}
                {t.songSearch.mostViewed}
              </Button>
            </div>
          )}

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
                  {t.songSearch.subscribers(selectedChannel.subscriberCount)} • {t.songSearch.videos(Number(selectedChannel.videoCount))}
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
              <div className="px-3 py-6 text-center text-sm text-muted-foreground">{t.songSearch.noMatches}</div>
            )}
            {/* Show channels list */}
            {activeTab === 'artists' && !selectedChannel && channels.map((channel) => (
              <button
                key={channel.channelId}
                onClick={() => handleSelectChannel(channel)}
                className={cn(
                  'w-full flex items-center gap-3 p-2 rounded-control transition-colors',
                  'hover:bg-muted/50 text-left group'
                )}
              >
                <img
                  src={channel.thumbnail}
                  alt=""
                  className="h-12 w-12 shrink-0 rounded-full bg-muted object-cover"
                  loading="lazy"
                  decoding="async"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{channel.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {t.songSearch.subscribers(channel.subscriberCount)}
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
                  aria-label={isAdded ? t.songSearch.addedAgain(result.title) : t.songSearch.add(result.title)}
                  className={cn(
                    'w-full flex items-center gap-3 p-2 rounded-control transition-colors',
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
                    {result.views !== undefined && <p className="text-xs text-muted-foreground">{t.songSearch.views(result.views)}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground font-mono">
                      {result.duration}
                    </span>
                    {isAdded ? (
                      <span className="flex items-center gap-1 text-xs font-semibold text-success">
                        <Check className="w-5 h-5" />
                        {t.songSearch.added}
                      </span>
                    ) : (
                      <Plus className="w-5 h-5 text-success opacity-60 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none" />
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
