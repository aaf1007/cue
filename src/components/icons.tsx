import React from 'react';
import {cueMark} from '../../shared/cueMark.ts';
import {glyph} from './glyph.tsx';
import {ArrowBendUpLeftIcon} from '@phosphor-icons/react/dist/ssr/ArrowBendUpLeft';
import {ArrowBendUpRightIcon} from '@phosphor-icons/react/dist/ssr/ArrowBendUpRight';
import {ArrowClockwiseIcon} from '@phosphor-icons/react/dist/ssr/ArrowClockwise';
import {ArrowDownIcon} from '@phosphor-icons/react/dist/ssr/ArrowDown';
import {ArrowLeftIcon} from '@phosphor-icons/react/dist/ssr/ArrowLeft';
import {ArrowUpIcon} from '@phosphor-icons/react/dist/ssr/ArrowUp';
import {ArrowUpRightIcon} from '@phosphor-icons/react/dist/ssr/ArrowUpRight';
import {ArrowsHorizontalIcon} from '@phosphor-icons/react/dist/ssr/ArrowsHorizontal';
import {ArrowsLeftRightIcon} from '@phosphor-icons/react/dist/ssr/ArrowsLeftRight';
import {ArrowsOutCardinalIcon} from '@phosphor-icons/react/dist/ssr/ArrowsOutCardinal';
import {ArrowsOutSimpleIcon} from '@phosphor-icons/react/dist/ssr/ArrowsOutSimple';
import {BellIcon} from '@phosphor-icons/react/dist/ssr/Bell';
import {CameraIcon} from '@phosphor-icons/react/dist/ssr/Camera';
import {CaretDownIcon} from '@phosphor-icons/react/dist/ssr/CaretDown';
import {CaretRightIcon} from '@phosphor-icons/react/dist/ssr/CaretRight';
import {CaretUpDownIcon} from '@phosphor-icons/react/dist/ssr/CaretUpDown';
import {ChatCircleTextIcon} from '@phosphor-icons/react/dist/ssr/ChatCircleText';
import {ChatTextIcon} from '@phosphor-icons/react/dist/ssr/ChatText';
import {CheckCircleIcon} from '@phosphor-icons/react/dist/ssr/CheckCircle';
import {CheckIcon} from '@phosphor-icons/react/dist/ssr/Check';
import {CircleDashedIcon} from '@phosphor-icons/react/dist/ssr/CircleDashed';
import {CircleHalfIcon} from '@phosphor-icons/react/dist/ssr/CircleHalf';
import {ClockCounterClockwiseIcon} from '@phosphor-icons/react/dist/ssr/ClockCounterClockwise';
import {ClockIcon} from '@phosphor-icons/react/dist/ssr/Clock';
import {CopyIcon} from '@phosphor-icons/react/dist/ssr/Copy';
import {CornersOutIcon} from '@phosphor-icons/react/dist/ssr/CornersOut';
import {CrosshairSimpleIcon} from '@phosphor-icons/react/dist/ssr/CrosshairSimple';
import {CursorIcon} from '@phosphor-icons/react/dist/ssr/Cursor';
import {DownloadSimpleIcon} from '@phosphor-icons/react/dist/ssr/DownloadSimple';
import {EraserIcon} from '@phosphor-icons/react/dist/ssr/Eraser';
import {EyeIcon} from '@phosphor-icons/react/dist/ssr/Eye';
import {FilePlusIcon} from '@phosphor-icons/react/dist/ssr/FilePlus';
import {FilmSlateIcon} from '@phosphor-icons/react/dist/ssr/FilmSlate';
import {FolderOpenIcon} from '@phosphor-icons/react/dist/ssr/FolderOpen';
import {FunnelSimpleIcon} from '@phosphor-icons/react/dist/ssr/FunnelSimple';
import {GearSixIcon} from '@phosphor-icons/react/dist/ssr/GearSix';
import {HardDriveIcon} from '@phosphor-icons/react/dist/ssr/HardDrive';
import {HeartIcon} from '@phosphor-icons/react/dist/ssr/Heart';
import {HourglassSimpleMediumIcon} from '@phosphor-icons/react/dist/ssr/HourglassSimpleMedium';
import {ImageSquareIcon} from '@phosphor-icons/react/dist/ssr/ImageSquare';
import {ImagesSquareIcon} from '@phosphor-icons/react/dist/ssr/ImagesSquare';
import {InfoIcon} from '@phosphor-icons/react/dist/ssr/Info';
import {IntersectThreeIcon} from '@phosphor-icons/react/dist/ssr/IntersectThree';
import {KeyboardIcon} from '@phosphor-icons/react/dist/ssr/Keyboard';
import {LightningIcon} from '@phosphor-icons/react/dist/ssr/Lightning';
import {LinkSimpleIcon} from '@phosphor-icons/react/dist/ssr/LinkSimple';
import {LockSimpleIcon} from '@phosphor-icons/react/dist/ssr/LockSimple';
import {LockSimpleOpenIcon} from '@phosphor-icons/react/dist/ssr/LockSimpleOpen';
import {MagicWandIcon} from '@phosphor-icons/react/dist/ssr/MagicWand';
import {MagnetStraightIcon} from '@phosphor-icons/react/dist/ssr/MagnetStraight';
import {MagnifyingGlassIcon} from '@phosphor-icons/react/dist/ssr/MagnifyingGlass';
import {MagnifyingGlassMinusIcon} from '@phosphor-icons/react/dist/ssr/MagnifyingGlassMinus';
import {MagnifyingGlassPlusIcon} from '@phosphor-icons/react/dist/ssr/MagnifyingGlassPlus';
import {MicrophoneIcon} from '@phosphor-icons/react/dist/ssr/Microphone';
import {MoonIcon} from '@phosphor-icons/react/dist/ssr/Moon';
import {MusicNotesIcon} from '@phosphor-icons/react/dist/ssr/MusicNotes';
import {NotePencilIcon} from '@phosphor-icons/react/dist/ssr/NotePencil';
import {NotepadIcon} from '@phosphor-icons/react/dist/ssr/Notepad';
import {PaletteIcon} from '@phosphor-icons/react/dist/ssr/Palette';
import {PauseIcon} from '@phosphor-icons/react/dist/ssr/Pause';
import {PencilSimpleLineIcon} from '@phosphor-icons/react/dist/ssr/PencilSimpleLine';
import {PlayCircleIcon} from '@phosphor-icons/react/dist/ssr/PlayCircle';
import {PlayIcon} from '@phosphor-icons/react/dist/ssr/Play';
import {PlusIcon} from '@phosphor-icons/react/dist/ssr/Plus';
import {ProhibitIcon} from '@phosphor-icons/react/dist/ssr/Prohibit';
import {PuzzlePieceIcon} from '@phosphor-icons/react/dist/ssr/PuzzlePiece';
import {QuotesIcon} from '@phosphor-icons/react/dist/ssr/Quotes';
import {RepeatIcon} from '@phosphor-icons/react/dist/ssr/Repeat';
import {RowsIcon} from '@phosphor-icons/react/dist/ssr/Rows';
import {ScissorsIcon} from '@phosphor-icons/react/dist/ssr/Scissors';
import {SidebarSimpleIcon} from '@phosphor-icons/react/dist/ssr/SidebarSimple';
import {SkipBackIcon} from '@phosphor-icons/react/dist/ssr/SkipBack';
import {SkipForwardIcon} from '@phosphor-icons/react/dist/ssr/SkipForward';
import {SlidersHorizontalIcon} from '@phosphor-icons/react/dist/ssr/SlidersHorizontal';
import {SpeakerHighIcon} from '@phosphor-icons/react/dist/ssr/SpeakerHigh';
import {SpeakerSimpleHighIcon} from '@phosphor-icons/react/dist/ssr/SpeakerSimpleHigh';
import {SpeakerXIcon} from '@phosphor-icons/react/dist/ssr/SpeakerX';
import {SpeedometerIcon} from '@phosphor-icons/react/dist/ssr/Speedometer';
import {StackIcon} from '@phosphor-icons/react/dist/ssr/Stack';
import {StopIcon} from '@phosphor-icons/react/dist/ssr/Stop';
import {SubtitlesIcon} from '@phosphor-icons/react/dist/ssr/Subtitles';
import {SunIcon} from '@phosphor-icons/react/dist/ssr/Sun';
import {TextAlignCenterIcon} from '@phosphor-icons/react/dist/ssr/TextAlignCenter';
import {TextAlignLeftIcon} from '@phosphor-icons/react/dist/ssr/TextAlignLeft';
import {TextAlignRightIcon} from '@phosphor-icons/react/dist/ssr/TextAlignRight';
import {TextTIcon} from '@phosphor-icons/react/dist/ssr/TextT';
import {TrashSimpleIcon} from '@phosphor-icons/react/dist/ssr/TrashSimple';
import {UploadSimpleIcon} from '@phosphor-icons/react/dist/ssr/UploadSimple';
import {UserSoundIcon} from '@phosphor-icons/react/dist/ssr/UserSound';
import {VideoCameraIcon} from '@phosphor-icons/react/dist/ssr/VideoCamera';
import {XIcon} from '@phosphor-icons/react/dist/ssr/X';

export const IconUnsaved = glyph(CircleDashedIcon);
export const IconSaving = glyph(HourglassSimpleMediumIcon);
export const IconSaved = glyph(CheckCircleIcon);
export const IconHistory = glyph(ClockCounterClockwiseIcon);
export const IconCompose = glyph(NotePencilIcon);
export const IconClose = glyph(XIcon);
export const IconCheck = glyph(CheckIcon);
export const IconSearch = glyph(MagnifyingGlassIcon);
export const IconImport = glyph(DownloadSimpleIcon);
export const IconExport = glyph(UploadSimpleIcon);
export const IconCamera = glyph(CameraIcon);
export const IconFrames = glyph(ImagesSquareIcon);
export const IconSystem = glyph(CircleHalfIcon);
export const IconSun = glyph(SunIcon);
export const IconMoon = glyph(MoonIcon);
export const IconSettings = glyph(SlidersHorizontalIcon);
export const IconKeyboard = glyph(KeyboardIcon);
export const IconFilter = glyph(FunnelSimpleIcon);

export const IconLoop = glyph(RepeatIcon);
export const IconToStart = glyph(SkipBackIcon);
export const IconToEnd = glyph(SkipForwardIcon);
export const IconPlay = glyph(PlayIcon, 'fill');
export const IconPause = glyph(PauseIcon, 'fill');
export const IconStop = glyph(StopIcon, 'fill');
export const IconVolume = glyph(SpeakerHighIcon);
export const IconMute = glyph(SpeakerXIcon);
export const IconSpeaker = glyph(SpeakerSimpleHighIcon);
export const IconFullscreen = glyph(CornersOutIcon);
export const IconSpeed = glyph(SpeedometerIcon);
export const IconTiming = glyph(ClockIcon);

export const IconPen = glyph(PencilSimpleLineIcon);
export const IconEraser = glyph(EraserIcon);
export const IconUndo = glyph(ArrowBendUpLeftIcon);
export const IconRedo = glyph(ArrowBendUpRightIcon);
export const IconTrash = glyph(TrashSimpleIcon);
export const IconCopy = glyph(CopyIcon);
export const IconText = glyph(TextTIcon);
export const IconMagnet = glyph(MagnetStraightIcon);
export const IconZoomIn = glyph(MagnifyingGlassPlusIcon);
export const IconZoomOut = glyph(MagnifyingGlassMinusIcon);
export const IconFit = glyph(ArrowsHorizontalIcon);
export const IconCursor = glyph(CursorIcon);
export const IconNext = glyph(CaretRightIcon);
export const IconExternal = glyph(ArrowUpRightIcon);
export const IconChevron = glyph(CaretDownIcon);
export const IconPlus = glyph(PlusIcon);
export const IconSwap = glyph(ArrowsLeftRightIcon);
export const IconRefresh = glyph(ArrowClockwiseIcon, 'bold');
export const IconSend = glyph(ArrowUpIcon, 'bold');
export const IconUp = glyph(ArrowUpIcon);
export const IconDown = glyph(ArrowDownIcon);
export const IconBack = glyph(ArrowLeftIcon);

export const IconAlignLeft = glyph(TextAlignLeftIcon);
export const IconAlignCenter = glyph(TextAlignCenterIcon);
export const IconAlignRight = glyph(TextAlignRightIcon);
export const IconMic = glyph(MicrophoneIcon);
export const IconSpeech = glyph(UserSoundIcon);
export const IconComment = glyph(ChatCircleTextIcon);
export const IconPlace = glyph(CrosshairSimpleIcon);
export const IconTransform = glyph(ArrowsOutSimpleIcon);
export const IconPosition = glyph(ArrowsOutCardinalIcon);
export const IconWords = glyph(QuotesIcon);
export const IconNone = glyph(ProhibitIcon);

export const IconMedia = glyph(FilmSlateIcon, 'fill');
export const IconAddMedia = glyph(FilePlusIcon);
export const IconSounds = glyph(MusicNotesIcon, 'fill');
export const IconCaptions = glyph(SubtitlesIcon, 'fill');
export const IconImages = glyph(ImageSquareIcon, 'fill');
export const IconOverlays = glyph(StackIcon, 'fill');
export const IconEffects = glyph(IntersectThreeIcon);
export const IconStyle = glyph(PaletteIcon, 'fill');
export const IconChat = glyph(ChatTextIcon, 'fill');
export const IconClip = glyph(VideoCameraIcon, 'fill');
export const IconNotes = glyph(NotepadIcon);
export const IconScissors = glyph(ScissorsIcon, 'bold');
export const IconSkills = glyph(PuzzlePieceIcon, 'fill');

export const IconBell = glyph(BellIcon);
export const IconChoice = glyph(CaretUpDownIcon);
export const IconDrive = glyph(HardDriveIcon);
export const IconGear = glyph(GearSixIcon);
export const IconHeart = glyph(HeartIcon);
export const IconInfo = glyph(InfoIcon);
export const IconLibrary = glyph(FolderOpenIcon);
export const IconLink = glyph(LinkSimpleIcon);
export const IconLock = glyph(LockSimpleIcon);
export const IconPlayback = glyph(PlayCircleIcon);
export const IconSidebar = glyph(SidebarSimpleIcon);
export const IconTracks = glyph(RowsIcon);

export const IconAuto = glyph(MagicWandIcon);
export const IconQuick = glyph(LightningIcon);
export const IconEye = glyph(EyeIcon);
export const IconUnlock = glyph(LockSimpleOpenIcon);

// Cue-specific editing diagrams and motion previews use the same 16-unit grid.
type P = {size?: number; className?: string};

const Svg: React.FC<P & {children: React.ReactNode; fill?: boolean}> = ({size = 16, className, children, fill}) => (
  <svg
    className={`icon ${className ?? ''}`}
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill={fill ? 'currentColor' : 'none'}
    stroke={fill ? 'none' : 'currentColor'}
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

export const IconSpark: React.FC<P> = (p) => <Svg {...p}><path d="M8 1C7 6 6 7 1 8c5 1 6 2 7 7 1-5 2-6 7-7-5-1-6-2-7-7Z" /></Svg>;
export const IconPanel: React.FC<P> = (p) => <Svg {...p}><rect x="2.3" y="2.8" width="11.4" height="10.4" rx="2.6" /><path d="M9.7 2.8h1.4a2.6 2.6 0 0 1 2.6 2.6v5.2a2.6 2.6 0 0 1-2.6 2.6H9.7Z" fill="currentColor" /><path d="M5.2 6.4 6.8 8 5.2 9.6" /></Svg>;
export const IconSplit: React.FC<P> = (p) => <Svg {...p}><path d="M8 1.8v12.4" /><path d="M5.5 4.5H3.2c-.4 0-.7.3-.7.7v5.6c0 .4.3.7.7.7h2.3M10.5 4.5h2.3c.4 0 .7.3.7.7v5.6c0 .4-.3.7-.7.7h-2.3" /></Svg>;
export const IconTransition: React.FC<P> = (p) => <Svg {...p} fill><path d="M3.6 3h3.6v10H3.6a2.1 2.1 0 0 1-2.1-2.1V5.1A2.1 2.1 0 0 1 3.6 3Z" /><path d="M9.6 3.75h2.8c.75 0 1.35.6 1.35 1.35v5.8c0 .75-.6 1.35-1.35 1.35H9.6" fill="none" stroke="currentColor" /></Svg>;
export const IconBlur: React.FC<P> = (p) => <Svg {...p}><rect x="2.4" y="2.4" width="11.2" height="11.2" rx="2.2" /><path d="M5.6 5.6h.01M8 5.6h.01M10.4 5.6h.01M5.6 8h.01M8 8h.01M10.4 8h.01M5.6 10.4h.01M8 10.4h.01M10.4 10.4h.01" /></Svg>;
export const IconFindText: React.FC<P> = (p) => <Svg {...p}><path d="M2.6 3.8h10.8M2.6 7.6h3.6M2.6 11.4h2.8" /><circle cx="10.2" cy="9.6" r="2.7" /><path d="m12.2 11.6 1.6 1.6" /></Svg>;
export const IconMotion: React.FC<P> = (p) => <Svg {...p}><circle cx="10.6" cy="8" r="3.2" /><path d="M2.6 5h3.6M1.8 8h3.6M2.6 11h3.6" /></Svg>;
export const IconMotionAuto: React.FC<P> = (p) => <Svg {...p}><path d="M3.9 12.8 8 3.2l4.1 9.6M5.3 9.6h5.4" /></Svg>;
export const IconMotionFade: React.FC<P> = (p) => <Svg {...p}><circle cx="6.3" cy="8" r="4.1" fill="currentColor" /><path d="M10.4 3.9a4.1 4.1 0 1 1 0 8.2" strokeDasharray="1.6 2.2" /></Svg>;
export const IconMotionSide: React.FC<P> = (p) => <Svg {...p}><path d="M3 8h9.6M8.6 3.9 12.7 8l-4.1 4.1" /></Svg>;
export const IconMotionDown: React.FC<P> = (p) => <Svg {...p}><path d="M8 3v9.6M3.9 8.6 8 12.7l4.1-4.1" /></Svg>;
export const IconMotionUp: React.FC<P> = (p) => <Svg {...p}><path d="M8 13V3.4M3.9 7.4 8 3.3l4.1 4.1" /></Svg>;
export const IconMotionPop: React.FC<P> = (p) => <Svg {...p} fill><path d="M7 2.8c.2-.6 1-.6 1.2 0l1 2.9c.1.2.2.3.4.4l2.9 1c.6.2.6 1 0 1.2l-2.9 1c-.2.1-.3.2-.4.4l-1 2.9c-.2.6-1 .6-1.2 0l-1-2.9a.7.7 0 0 0-.4-.4l-2.9-1c-.6-.2-.6-1 0-1.2l2.9-1c.2-.1.3-.2.4-.4Z" /><circle cx="12.6" cy="3.6" r="1.1" /><circle cx="12.9" cy="12.6" r="0.9" /></Svg>;
export const IconMotionType: React.FC<P> = (p) => <Svg {...p}><path d="M2.4 5.4V4.2h6.8v1.2M5.8 4.2v7.6M4.6 11.8H7M12.4 2.8v10.4M11.2 2.6h2.4M11.2 13.4h2.4" /></Svg>;
export const IconMotionWords: React.FC<P> = (p) => <Svg {...p}><path d="M2.6 5.2h4.2M9.2 5.2h4.2M2.6 8.6h6" /><path d="M11 8.6h2.4M2.6 12h3" opacity="0.4" /></Svg>;
export const IconSafe: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 5.4V2.5h2.9M10.6 2.5h2.9v2.9M13.5 10.6v2.9h-2.9M5.4 13.5H2.5v-2.9" /><rect x="5.3" y="5.3" width="5.4" height="5.4" rx=".9" /></Svg>;

export const Logo: React.FC<{size?: number}> = ({size = 20}) => (
  <svg className="logo" width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
    <path d={cueMark} />
  </svg>
);
