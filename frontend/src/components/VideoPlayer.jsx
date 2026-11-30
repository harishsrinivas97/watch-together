import { useRef, useState, useEffect } from 'react';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  RotateCcw,
  RotateCw,
  PictureInPicture2,
  Subtitles,
  Loader2,
  Film,
  AlertTriangle,
  Copy,
  Check,
  Upload,
  Languages
} from 'lucide-react';
import { formatTime } from '../utils/api';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export default function VideoPlayer({
  videoRef,
  isHost,
  movieMeta,
  isPlaying,
  currentTime,
  duration,
  playbackRate,
  isBuffering,
  peerBuffering,
  videoError,
  transcodeProgress,
  reactions = [],
  audioTracks = [],
  selectedAudioTrack = 0,
  audioError = '',
  onSelectAudioTrack,
  onSendReaction,
  onPlayPause,
  onSeek,
  onSkip,
  onRateChange,
  onLocalTimeUpdate,
  onBufferingChange,
  onLoadedMetadata,
  onVideoError,
  onFileSelect
}) {
  const containerRef = useRef(null);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [subtitleUrl, setSubtitleUrl] = useState(null);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const hideTimerRef = useRef(null);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Netflix/YouTube-style keyboard shortcuts (ignored while typing in chat/inputs)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (!movieMeta) return;

      if (e.code === 'Space' || e.key === 'k') {
        e.preventDefault();
        onPlayPause?.();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onSkip?.(-10);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onSkip?.(10);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleMouseMove = () => {
    setShowControls(true);
    clearTimeout(hideTimerRef.current);
    if (isPlaying) {
      hideTimerRef.current = setTimeout(() => setShowControls(false), 3000);
    }
  };

  const toggleMute = () => {
    if (!videoRef.current) return;
    const nextMuted = !muted;
    videoRef.current.muted = nextMuted;
    setMuted(nextMuted);
  };

  const handleVolumeChange = (e) => {
    const val = parseFloat(e.target.value);
    setVolume(val);
    if (videoRef.current) {
      videoRef.current.volume = val;
      videoRef.current.muted = val === 0;
    }
    setMuted(val === 0);
  };

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      await containerRef.current.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  };

  const togglePiP = async () => {
    if (!videoRef.current) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await videoRef.current.requestPictureInPicture();
      }
    } catch (err) {
      console.warn('PiP not available:', err.message);
    }
  };

  const handleSubtitleUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (subtitleUrl) URL.revokeObjectURL(subtitleUrl);

    if (file.name.endsWith('.srt')) {
      // Convert SRT to WebVTT on the fly
      file.text().then((srt) => {
        const vtt = 'WEBVTT\n\n' + srt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
        const blob = new Blob([vtt], { type: 'text/vtt' });
        setSubtitleUrl(URL.createObjectURL(blob));
      });
    } else {
      setSubtitleUrl(URL.createObjectURL(file));
    }
  };

  const effectiveDuration = Math.max(duration || 0, movieMeta?.duration || 0);
  const progressPercent = effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => isPlaying && setShowControls(false)}
      className="group relative aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl shadow-purple-950/30"
    >
      <video
        ref={videoRef}
        className="h-full w-full object-contain"
        playsInline
        preload="auto"
        onClick={onPlayPause}
        onTimeUpdate={(e) => {
          onLocalTimeUpdate?.(e);
          if (isBuffering) onBufferingChange?.(false);
        }}
        onLoadedMetadata={onLoadedMetadata}
        onWaiting={() => onBufferingChange?.(true)}
        onPlaying={() => onBufferingChange?.(false)}
        onCanPlay={() => onBufferingChange?.(false)}
        onError={onVideoError}
      >
        {subtitleUrl && <track kind="subtitles" src={subtitleUrl} srcLang="en" label="Subtitles" default />}
      </video>

      {/* Live FFmpeg Transcode Preparation Overlay */}
      {transcodeProgress !== null && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#09090f]/95 p-6 text-center">
          <Loader2 className="h-10 w-10 animate-spin text-purple-400" />
          <p className="mt-3 text-sm font-semibold text-white">
            Converting unsupported codec (H.265/MKV) for live playback... {transcodeProgress}%
          </p>
          <div className="mt-3 h-2 w-64 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full gradient-accent transition-all duration-200"
              style={{ width: `${transcodeProgress}%` }}
            />
          </div>
          <p className="mt-2 text-xs text-zinc-400">
            Streaming starts automatically once ready.
          </p>
        </div>
      )}

      {/* Video codec/format error overlay */}
      {videoError && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-[#09090f]/95 p-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/15 text-amber-400">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <p className="text-base font-semibold text-white">Unsupported Browser Video Codec</p>
          <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-zinc-300">{videoError}</p>
          <p className="mt-2 max-w-lg text-[11px] text-zinc-400">
            Tip: For H.265 MP4s, try opening in <strong className="text-zinc-200">Microsoft Edge</strong> or{' '}
            <strong className="text-zinc-200">Safari</strong>, or convert to MP4 (H.264/AAC) for universal browser playback.
          </p>

          {isHost && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <label className="cursor-pointer rounded-xl gradient-accent px-4 py-2 text-xs font-semibold text-white shadow transition hover:opacity-95">
                <span className="inline-flex items-center gap-1.5">
                  <Upload className="h-3.5 w-3.5" /> Choose Another Movie
                </span>
                <input
                  type="file"
                  accept="video/*,.mkv,.avi,.mov,.flv,.wmv,.ts,.m4v"
                  className="hidden"
                  onChange={onFileSelect}
                />
              </label>

              <button
                type="button"
                onClick={() => {
                  const name = movieMeta?.title || 'movie';
                  const cmd = `ffmpeg -i "${name}.mkv" -c:v libx264 -c:a aac -movflags +faststart "${name}_web.mp4"`;
                  navigator.clipboard.writeText(cmd);
                  setCopiedCmd(true);
                  setTimeout(() => setCopiedCmd(false), 2500);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10"
              >
                {copiedCmd ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedCmd ? 'Copied FFmpeg Command!' : 'Copy FFmpeg Convert Command'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Center Play Button Overlay when paused with a loaded movie */}
      {movieMeta && !isPlaying && !isBuffering && !videoError && (
        <button
          type="button"
          onClick={onPlayPause}
          className="absolute inset-0 z-10 flex items-center justify-center bg-black/25 transition hover:bg-black/35"
          title="Play Movie"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full gradient-accent text-white shadow-2xl shadow-purple-600/50 transition transform hover:scale-105">
            <Play className="h-7 w-7 translate-x-0.5 fill-current" />
          </div>
        </button>
      )}

      {/* Empty state before movie is loaded */}
      {!movieMeta && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-[#10101c] via-[#09090f] to-[#130f26] p-6 text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-purple-500/30 bg-purple-600/15">
            <Film className="h-8 w-8 text-purple-400" />
          </div>
          <h3 className="text-lg font-semibold text-white">
            {isHost ? 'Select a local movie to start streaming' : 'Waiting for host to select a movie...'}
          </h3>
          <p className="mt-1.5 max-w-md text-sm text-zinc-400">
            {isHost
              ? 'Your movie stays on your computer and streams directly to your friend via encrypted WebRTC.'
              : 'Once the host picks a movie and starts playback, the live stream will appear here automatically.'}
          </p>
        </div>
      )}

      {/* Click to Unmute Pill when browser autoplay muted the stream */}
      {isPlaying && (muted || videoRef.current?.muted) && movieMeta && (
        <button
          type="button"
          onClick={() => {
            if (videoRef.current) {
              videoRef.current.muted = false;
              videoRef.current.volume = volume || 1;
            }
            setMuted(false);
          }}
          className="absolute right-4 top-4 z-30 inline-flex items-center gap-1.5 rounded-full border border-purple-500/50 bg-black/80 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md transition hover:bg-purple-600"
        >
          <VolumeX className="h-3.5 w-3.5 text-red-400" /> Click to Unmute
        </button>
      )}

      {/* Buffering overlay */}
      {(isBuffering || peerBuffering) && isPlaying && movieMeta && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-black/55 backdrop-blur-xs">
          <Loader2 className="h-10 w-10 animate-spin text-purple-400" />
          <p className="mt-2 text-xs font-medium text-zinc-200">
            {peerBuffering ? 'Partner is buffering...' : 'Buffering stream...'}
          </p>
        </div>
      )}

      {/* Floating Live Emoji Reactions */}
      <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
        {reactions.map((r) => (
          <div
            key={r.id}
            style={{ left: `${r.left}%` }}
            className="animate-bounce absolute bottom-20 flex flex-col items-center opacity-95 drop-shadow-lg"
          >
            <span className="text-3xl">{r.emoji}</span>
            <span className="rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
              {r.senderName}
            </span>
          </div>
        ))}
      </div>

      {/* Controls Bar */}
      <div
        className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-4 pb-3 pt-10 transition-opacity duration-300 ${
          showControls || !isPlaying ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {/* Progress Bar */}
        <div className="mb-3 flex items-center gap-3">
          <span className="w-12 text-right font-mono text-xs text-zinc-300">{formatTime(currentTime)}</span>
          <div className="relative flex-1">
            <input
              type="range"
              min={0}
              max={effectiveDuration || 100}
              step={0.1}
              value={Math.min(currentTime, effectiveDuration || 100)}
              onChange={(e) => onSeek(parseFloat(e.target.value))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/20 accent-purple-500"
              style={{
                background: `linear-gradient(to right, #8b5cf6 ${progressPercent}%, rgba(255,255,255,0.2) ${progressPercent}%)`
              }}
            />
          </div>
          <span className="w-12 font-mono text-xs text-zinc-400">{formatTime(effectiveDuration)}</span>
        </div>

        <div className="flex items-center justify-between gap-2">
          {/* Left controls */}
          <div className="flex items-center gap-1.5 sm:gap-2.5">
            <button
              onClick={onPlayPause}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-purple-600 text-white transition hover:bg-purple-500"
              title={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-0.5" />}
            </button>

            <button
              onClick={() => onSkip(-10)}
              className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
              title="Back 10s"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
            <button
              onClick={() => onSkip(10)}
              className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
              title="Forward 10s"
            >
              <RotateCw className="h-4 w-4" />
            </button>

            <div className="hidden items-center gap-1.5 sm:flex">
              <button
                onClick={toggleMute}
                className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
                title={muted ? 'Unmute' : 'Mute'}
              >
                {muted || volume === 0 ? <VolumeX className="h-4 w-4 text-red-400" /> : <Volume2 className="h-4 w-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={handleVolumeChange}
                className="h-1 w-20 cursor-pointer accent-purple-500"
              />
            </div>
          </div>

          {/* Right controls */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Quick Floating Reactions */}
            {movieMeta && onSendReaction && (
              <div className="hidden items-center gap-0.5 rounded-lg border border-white/10 bg-white/5 px-1.5 py-1 md:flex">
                {['❤️', '😂', '😮', '🔥', '🍿'].map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => onSendReaction(em)}
                    className="rounded px-1 text-sm transition hover:scale-125 hover:bg-white/10"
                    title={`React ${em}`}
                  >
                    {em}
                  </button>
                ))}
              </div>
            )}

            {/* Audio Language Selector */}
            {movieMeta && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setShowAudioMenu((s) => !s);
                    setShowSpeedMenu(false);
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                    audioTracks.length > 0
                      ? 'border-purple-500/40 bg-purple-600/20 text-purple-200 hover:bg-purple-600/30'
                      : 'border-white/10 bg-white/5 text-zinc-400 hover:bg-white/10'
                  }`}
                  title="Audio Language"
                >
                  <Languages className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {audioTracks.find((t) => t.index === selectedAudioTrack)?.language || 'Audio'}
                  </span>
                </button>
                {showAudioMenu && (
                  <div className="absolute bottom-10 right-0 z-30 w-52 rounded-xl border border-white/10 bg-[#141422] p-1.5 shadow-xl">
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Audio Language
                    </div>
                    {audioTracks.length === 0 ? (
                      <div className="px-2.5 py-2 text-xs text-zinc-400">
                        {audioError || 'Single default audio track'}
                      </div>
                    ) : (
                      audioTracks.map((track) => (
                        <button
                          key={track.index}
                          type="button"
                          onClick={() => {
                            onSelectAudioTrack?.(track.index);
                            setShowAudioMenu(false);
                          }}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            selectedAudioTrack === track.index
                              ? 'bg-purple-600 text-white'
                              : 'text-zinc-300 hover:bg-white/10'
                          }`}
                        >
                          <span className="font-medium">{track.language}</span>
                          <span className="text-[10px] opacity-75">
                            {track.codec?.toUpperCase()}
                            {track.title && track.title !== track.language ? ` • ${track.title}` : ''}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Playback Speed */}
            <div className="relative">
              <button
                onClick={() => setShowSpeedMenu((s) => !s)}
                className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-zinc-200 transition hover:bg-white/15"
                title="Playback Speed"
              >
                {playbackRate}x
              </button>
              {showSpeedMenu && (
                <div className="absolute bottom-10 right-0 z-30 w-24 rounded-xl border border-white/10 bg-[#141422] p-1 shadow-xl">
                  {SPEEDS.map((spd) => (
                    <button
                      key={spd}
                      onClick={() => {
                        onRateChange(spd);
                        setShowSpeedMenu(false);
                      }}
                      className={`block w-full rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                        playbackRate === spd ? 'bg-purple-600 text-white' : 'text-zinc-300 hover:bg-white/10'
                      }`}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Subtitles */}
            <label
              className={`cursor-pointer rounded-lg p-2 transition hover:bg-white/10 ${
                subtitleUrl ? 'text-purple-400' : 'text-zinc-300 hover:text-white'
              }`}
              title="Load .vtt or .srt subtitles"
            >
              <Subtitles className="h-4 w-4" />
              <input type="file" accept=".vtt,.srt" className="hidden" onChange={handleSubtitleUpload} />
            </label>

            {/* Picture in Picture */}
            {document.pictureInPictureEnabled && (
              <button
                onClick={togglePiP}
                className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
                title="Picture-in-Picture"
              >
                <PictureInPicture2 className="h-4 w-4" />
              </button>
            )}

            {/* Fullscreen */}
            <button
              onClick={toggleFullscreen}
              className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
