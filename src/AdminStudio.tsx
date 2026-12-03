import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Check, Clapperboard, Copy, Eye, EyeOff, Film, FileText, FolderOpen, FolderUp, Image as ImageIcon, Inbox, LayoutDashboard, LoaderCircle, LockKeyhole, LogOut, Menu, Pencil, Plus, RefreshCw, Save, Search, Settings2, ShieldCheck, Sparkles, Trash2, Users, X } from 'lucide-react';
import type { User } from '@supabase/supabase-js';
import { backend, DEFAULT_SITE_CONTENT, normalizeSiteContent, type CreatorProgram, type SiteContent, type SiteSettings, validDiscordProfileUrl, validHttps, validXUrl } from './lib/content';
import type { Work } from './CrownDEXV4';
import AdminInbox from './AdminInbox';
import './admin.css';

type Page = 'overview' | 'inbox' | 'videos' | 'media' | 'programs' | 'identity' | 'content';
type AuthStage = 'loading' | 'signed-out' | 'not-authorized' | 'authorized';
type Source = 'x' | 'uploaded';
type VideoForm = { id: string; title: string; description: string; category: string; url: string; video_url: string; thumbnail: string; featured: boolean; published: boolean; source: Source };
type ProgramForm = { id: string; name: string; role: string; description: string; url: string; logo_url: string; published: boolean };
// A real select replaces the legacy datalist, whose suggestion popup can show only one item.
// Keep saved custom categories selectable so editing an existing project never silently reclassifies it.
const VIDEO_CATEGORIES = ['AI Creations', 'AI Short Films', 'Memes', 'Product Ads', 'Short Stories', 'Funny Shorts', 'Visual Direction', 'Visual Experiments'] as const;
const emptyVideo = (): VideoForm => ({ id: '', title: '', description: '', category: 'AI Creations', url: '', video_url: '', thumbnail: '', featured: false, published: true, source: 'x' });
const emptyProgram = (): ProgramForm => ({ id: '', name: '', role: 'CREATOR', description: '', url: '', logo_url: '', published: true });
const initialSettings: SiteSettings = { id: 1, about_intro: '', about_secondary: '', x_profile: 'https://x.com/_CrownDEX', telegram_url: 'https://t.me/didarul_habib96', discord_url: '', avatar_url: '', favicon_url: '' };
const MAX_VIDEO_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_UPLOAD_BYTES = 8 * 1024 * 1024;
const TUS_CHUNK_BYTES = 6 * 1024 * 1024;
type UploadTarget = 'video' | 'thumbnail' | 'logo' | 'avatar' | 'favicon' | 'siteAboutPortrait' | 'siteHeroPoster';
type MediaKind = 'image' | 'video';
type MediaAsset = {
  path: string;
  name: string;
  url: string;
  kind: MediaKind;
  mimeType: string;
  size: number;
  createdAt: string;
  references: string[];
};

function storageMediaPath(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const pathname = new URL(value).pathname;
    const marker = '/storage/v1/object/public/portfolio-media/';
    const index = pathname.indexOf(marker);
    return index < 0 ? '' : decodeURIComponent(pathname.slice(index + marker.length));
  } catch {
    return '';
  }
}

function formatMediaSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Size unavailable';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

function formatMediaDate(value: string) {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
}

async function prepareFavicon(file: File): Promise<File> {
  const image = await createImageBitmap(file);
  try {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Your browser could not prepare the favicon image.');
    const scale = Math.max(size / image.width, size / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    context.clearRect(0, 0, size, size);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(value => value ? resolve(value) : reject(new Error('The favicon image could not be converted to PNG.')), 'image/png');
    });
    return new File([blob], `favicon-${Date.now()}.png`, { type: 'image/png', lastModified: Date.now() });
  } finally {
    image.close();
  }
}

async function listPortfolioMedia(): Promise<MediaAsset[]> {
  if (!backend) throw new Error('Supabase is not connected.');
  const storage = backend.storage.from('portfolio-media');
  const pendingFolders = [''];
  const visitedFolders = new Set<string>(['']);
  const assets: MediaAsset[] = [];

  while (pendingFolders.length) {
    const folder = pendingFolders.shift()!;
    let offset = 0;
    while (true) {
      const { data, error } = await storage.list(folder, {
        limit: 100,
        offset,
        sortBy: { column: 'created_at', order: 'desc' },
      });
      if (error) throw error;
      const rows = data ?? [];
      for (const item of rows) {
        const path = folder ? `${folder}/${item.name}` : item.name;
        if (item.id === null) {
          if (!visitedFolders.has(path)) {
            visitedFolders.add(path);
            pendingFolders.push(path);
          }
          continue;
        }
        const metadata = (item.metadata ?? {}) as Record<string, unknown>;
        const mimeType = String(metadata.mimetype ?? metadata.contentType ?? '');
        const isVideo = /^video\//i.test(mimeType) || /\.(mp4|webm|mov|m4v)$/i.test(item.name);
        const isImage = /^image\//i.test(mimeType) || /\.(jpe?g|png|webp|avif|gif|svg)$/i.test(item.name);
        if (!isVideo && !isImage) continue;
        assets.push({
          path,
          name: item.name,
          url: storage.getPublicUrl(path).data.publicUrl,
          kind: isVideo ? 'video' : 'image',
          mimeType: mimeType || (isVideo ? 'video/*' : 'image/*'),
          size: Number(metadata.size ?? 0),
          createdAt: String(item.created_at ?? item.updated_at ?? ''),
          references: [],
        });
      }
      if (rows.length < 100) break;
      offset += rows.length;
    }
  }

  return assets.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
}

function encodeMetadata(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function uploadLargeVideoTus(file: File, path: string, resumeKey: string, onProgress: (percent: number) => void) {
  if (!backend) throw new Error('Supabase is not connected.');
  const { data, error } = await backend.auth.getSession();
  if (error || !data.session?.access_token) throw new Error('Your admin session expired. Sign in again and retry the upload.');
  const projectUrl = (import.meta.env.VITE_SUPABASE_URL ?? '').trim();
  const publicKey = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
  const projectRef = new URL(projectUrl).hostname.split('.')[0];
  const endpoint = `https://${projectRef}.storage.supabase.co/storage/v1/upload/resumable`;
  const headers = { 'Tus-Resumable': '1.0.0', authorization: `Bearer ${data.session.access_token}`, apikey: publicKey };
  const uploadSessionKey = `${resumeKey}:tus-url`;
  let uploadUrl = localStorage.getItem(uploadSessionKey);
  let offset = 0;

  if (uploadUrl) {
    const head = await fetch(uploadUrl, { method: 'HEAD', headers });
    if (head.ok && Number(head.headers.get('Upload-Length') ?? file.size) === file.size) {
      offset = Number(head.headers.get('Upload-Offset') ?? 0);
    } else if (head.status === 404 || head.status === 410) {
      uploadUrl = null;
      localStorage.removeItem(uploadSessionKey);
    } else {
      throw new Error(`Could not resume the previous upload (${head.status}). Sign in again or retry when the connection is stable.`);
    }
  }

  if (!uploadUrl) {
    const metadata = [
      `bucketName ${encodeMetadata('portfolio-media')}`,
      `objectName ${encodeMetadata(path)}`,
      `contentType ${encodeMetadata(file.type)}`,
      `cacheControl ${encodeMetadata('3600')}`
    ].join(',');
    const created = await fetch(endpoint, {
      method: 'POST',
      headers: { ...headers, 'Upload-Length': String(file.size), 'Upload-Metadata': metadata },
    });
    if (!created.ok) throw new Error(`Could not start resumable upload (${created.status}): ${await created.text()}`);
    const location = created.headers.get('Location');
    if (!location) throw new Error('Supabase did not return an upload session URL.');
    uploadUrl = new URL(location, endpoint).toString();
    localStorage.setItem(uploadSessionKey, uploadUrl);
    offset = 0;
  }

  while (offset < file.size) {
    const end = Math.min(offset + TUS_CHUNK_BYTES, file.size);
    const chunk = file.slice(offset, end);
    let attempt = 0;
    while (true) {
      const response = await fetch(uploadUrl, {
        method: 'PATCH',
        headers: { ...headers, 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' },
        body: chunk,
      });
      if (response.ok) {
        offset = Number(response.headers.get('Upload-Offset') ?? end);
        onProgress(Math.min(100, Math.round((offset / file.size) * 100)));
        break;
      }
      if (![408, 409, 429, 500, 502, 503, 504].includes(response.status) || attempt >= 4) {
        throw new Error(`Upload interrupted (${response.status}): ${await response.text()}`);
      }
      await new Promise(resolve => window.setTimeout(resolve, [1000, 2000, 4000, 8000][attempt]));
      const head = await fetch(uploadUrl, { method: 'HEAD', headers });
      if (!head.ok) throw new Error('The resumable upload session expired. Select the file again to restart.');
      offset = Number(head.headers.get('Upload-Offset') ?? offset);
      attempt += 1;
      if (offset >= file.size) break;
    }
  }
  localStorage.removeItem(uploadSessionKey);
  localStorage.removeItem(resumeKey);
  onProgress(100);
}

type SiteContentKey = keyof SiteContent;
const siteContentGroups: Array<{ title: string; description: string; fields: Array<{ key: SiteContentKey; label: string; multiline?: boolean; inputType?: 'text' | 'url' | 'email' }> }> = [
  { title: 'Navigation & header', description: 'Public navigation labels and the header call-to-action.', fields: [
    { key: 'navHome', label: 'Home menu label' }, { key: 'navWork', label: 'Work menu label' }, { key: 'navStudio', label: 'Studio menu label' }, { key: 'navServices', label: 'Services menu label' }, { key: 'navContact', label: 'Contact menu label' }, { key: 'headerCta', label: 'Header contact button' }
  ] },
  { title: 'Home / hero', description: 'Main identity, all three headline lines, supporting copy and calls to action.', fields: [
    { key: 'heroIdentity', label: 'Creator identity' }, { key: 'heroAvailability', label: 'Availability line' }, { key: 'heroBrandLead', label: 'Brand first part' }, { key: 'heroBrandAccent', label: 'Brand accent part' },
    { key: 'heroLineOneLead', label: 'Hero line 2 — main text' }, { key: 'heroLineOneAccent', label: 'Hero line 2 — gradient text' }, { key: 'heroLineTwoLead', label: 'Hero line 3 — outline text' }, { key: 'heroLineTwoAccent', label: 'Hero line 3 — gradient text' },
    { key: 'heroDescription', label: 'Hero description', multiline: true }, { key: 'heroPrimaryCta', label: 'Primary button' }, { key: 'heroStudioCta', label: 'Studio button' }, { key: 'heroSocialCta', label: 'Social button' },
    { key: 'heroChipOne', label: 'Hero chip 1' }, { key: 'heroChipTwo', label: 'Hero chip 2' }, { key: 'heroChipThree', label: 'Hero chip 3' }, { key: 'marqueeText', label: 'Moving marquee text', multiline: true },
    { key: 'heroShowreelChipOne', label: 'Showreel chip 1' }, { key: 'heroShowreelChipTwo', label: 'Showreel chip 2' }, { key: 'heroShowreelRatio', label: 'Showreel ratio label' }, { key: 'heroShowreelRecLabel', label: 'Showreel recording label' }, { key: 'heroShowreelCaptionLabel', label: 'Showreel caption label' }, { key: 'heroShowreelFallbackTitle', label: 'Showreel fallback title' }, { key: 'heroBottomLabel', label: 'Hero bottom scroll label' }, { key: 'marqueeMetaLabel', label: 'Marquee top-left label' }, { key: 'marqueeCopyright', label: 'Marquee copyright (use {year})' }
  ] },
  { title: 'Selected work & archive', description: 'Headings, descriptions, filter labels and sorting label.', fields: [
    { key: 'selectedWorkEyebrow', label: 'Selected work eyebrow' }, { key: 'selectedWorkTitleLead', label: 'Selected work heading — first part' }, { key: 'selectedWorkTitleAccent', label: 'Selected work heading — accent' }, { key: 'selectedWorkDescription', label: 'Selected work description', multiline: true },
    { key: 'archiveEyebrow', label: 'Archive eyebrow' }, { key: 'archiveTitleLead', label: 'Archive heading — first part' }, { key: 'archiveTitleAccent', label: 'Archive heading — accent' }, { key: 'archiveDescription', label: 'Archive description', multiline: true },
    { key: 'filterAll', label: 'Filter: All' }, { key: 'filterAi', label: 'Filter: AI creations' }, { key: 'filterFunny', label: 'Filter: Funny shorts' }, { key: 'filterAds', label: 'Filter: Product ads' }, { key: 'sortLabel', label: 'Sort label' }
  ] },
  { title: 'Services', description: 'All three service titles and descriptions.', fields: [
    { key: 'servicesEyebrow', label: 'Services eyebrow' }, { key: 'servicesTitleLead', label: 'Services heading — first part' }, { key: 'servicesTitleAccent', label: 'Services heading — accent' }, { key: 'servicesDescription', label: 'Services introduction', multiline: true },
    { key: 'serviceOneTitle', label: 'Service 1 title' }, { key: 'serviceOneDescription', label: 'Service 1 description', multiline: true }, { key: 'serviceTwoTitle', label: 'Service 2 title' }, { key: 'serviceTwoDescription', label: 'Service 2 description', multiline: true }, { key: 'serviceThreeTitle', label: 'Service 3 title' }, { key: 'serviceThreeDescription', label: 'Service 3 description', multiline: true }, { key: 'serviceExploreLabel', label: 'Inactive service prompt' }, { key: 'servicePreviewLabel', label: 'Service preview prefix' }, { key: 'servicePreviewFallbackEyebrow', label: 'Service preview fallback eyebrow' }, { key: 'servicePreviewFallbackTitle', label: 'Service preview fallback title' }
  ] },
  { title: 'About / Studio', description: 'Portrait labels, toolkit and the Studio section heading. The two biography paragraphs and social URLs remain in Profile & Links.', fields: [
    { key: 'aboutEyebrow', label: 'Studio eyebrow' }, { key: 'aboutTitleLead', label: 'Studio heading — first part' }, { key: 'aboutTitleAccent', label: 'Studio heading — accent' },
    { key: 'aboutPortraitChipOne', label: 'Portrait floating label 1' }, { key: 'aboutPortraitChipTwo', label: 'Portrait floating label 2' }, { key: 'aboutPortraitChipThree', label: 'Portrait floating label 3 (blank hides it)' },
    { key: 'aboutToolkitLabel', label: 'Toolkit heading' }, { key: 'aboutToolkitOne', label: 'Toolkit item 1' }, { key: 'aboutToolkitTwo', label: 'Toolkit item 2' }, { key: 'aboutToolkitThree', label: 'Toolkit item 3' }, { key: 'aboutStatsFilmsLabel', label: 'Films counter label' }, { key: 'aboutStatsViewsLabel', label: 'Views counter label' }, { key: 'aboutStatsYearsLabel', label: 'Years counter label' }, { key: 'aboutLinkXLabel', label: 'About X link label' }, { key: 'aboutLinkTelegramLabel', label: 'About Telegram link label' }
  ] },
  { title: 'Creator programs', description: 'The heading and introduction above your program cards.', fields: [
    { key: 'programsEyebrow', label: 'Programs eyebrow' }, { key: 'programsTitleLead', label: 'Programs heading — first part' }, { key: 'programsTitleAccent', label: 'Programs heading — accent' }, { key: 'programsDescription', label: 'Programs description', multiline: true }
  ] },
  { title: 'Creative process', description: 'Edit every step of the process section.', fields: [
    { key: 'processEyebrow', label: 'Process eyebrow' }, { key: 'processTitleLead', label: 'Process heading — first part' }, { key: 'processTitleAccent', label: 'Process heading — accent' },
    { key: 'processOneLabel', label: 'Step 1 label' }, { key: 'processOneTitle', label: 'Step 1 title' }, { key: 'processOneDescription', label: 'Step 1 description', multiline: true },
    { key: 'processTwoLabel', label: 'Step 2 label' }, { key: 'processTwoTitle', label: 'Step 2 title' }, { key: 'processTwoDescription', label: 'Step 2 description', multiline: true },
    { key: 'processThreeLabel', label: 'Step 3 label' }, { key: 'processThreeTitle', label: 'Step 3 title' }, { key: 'processThreeDescription', label: 'Step 3 description', multiline: true }
  ] },
  { title: 'Contact section & form', description: 'Contact copy, field labels, placeholders and the form button.', fields: [
    { key: 'contactEyebrow', label: 'Contact eyebrow' }, { key: 'contactTitleLead', label: 'Contact heading — first part' }, { key: 'contactTitleAccent', label: 'Contact heading — accent' }, { key: 'contactDescription', label: 'Contact description', multiline: true },
    { key: 'contactNameLabel', label: 'Name field label' }, { key: 'contactNamePlaceholder', label: 'Name placeholder' }, { key: 'contactEmailLabel', label: 'Email field label' }, { key: 'contactEmailPlaceholder', label: 'Email placeholder' },
    { key: 'contactProjectLabel', label: 'Project type label' }, { key: 'contactBriefLabel', label: 'Brief field label' }, { key: 'contactBriefPlaceholder', label: 'Brief placeholder' },
    { key: 'contactFormButton', label: 'Form button (no recipient email)' }, { key: 'contactEmailButton', label: 'Form button (email configured)' }, { key: 'contactFormHint', label: 'Form helper text', multiline: true }, { key: 'contactEmail', label: 'Contact recipient email', inputType: 'email' }, { key: 'contactProjectOptionOne', label: 'Project option 1' }, { key: 'contactProjectOptionTwo', label: 'Project option 2' }, { key: 'contactProjectOptionThree', label: 'Project option 3' }, { key: 'contactProjectOptionFour', label: 'Project option 4' }, { key: 'contactProjectOptionFive', label: 'Project option 5' }, { key: 'contactLinkXLabel', label: 'Contact X link label' }, { key: 'contactLinkTelegramLabel', label: 'Contact Telegram link label' }, { key: 'contactLinkEmailLabel', label: 'Contact email link label' }, { key: 'contactCopyEmailLabel', label: 'Copy email button label' }, { key: 'contactCopyEmailCopiedLabel', label: 'Copied confirmation label' }
  ] },
  { title: 'Footer & social buttons', description: 'Footer text and the larger X / Telegram / Discord / email buttons.', fields: [
    { key: 'footerLeftLabel', label: 'Footer left label' }, { key: 'footerBrand', label: 'Footer wordmark' }, { key: 'footerRightLabel', label: 'Footer right label' },
    { key: 'footerXLabel', label: 'X button title' }, { key: 'footerXHandle', label: 'X button subtext' }, { key: 'footerTelegramLabel', label: 'Telegram button title' }, { key: 'footerTelegramHandle', label: 'Telegram button subtext' }, { key: 'footerDiscordLabel', label: 'Discord button title' }, { key: 'footerDiscordHandle', label: 'Discord button subtext' }, { key: 'footerEmailLabel', label: 'Email button title' }, { key: 'footerBackTopLabel', label: 'Back to top label' }
  ] }
];

const sidebar = [
  { key: 'overview' as Page, title: 'Overview', icon: LayoutDashboard },
  { key: 'inbox' as Page, title: 'Inbox', icon: Inbox },
  { key: 'videos' as Page, title: 'Portfolio & videos', icon: Clapperboard },
  { key: 'media' as Page, title: 'Media Library', icon: FolderOpen },
  { key: 'programs' as Page, title: 'Creator programs', icon: Users },
  { key: 'identity' as Page, title: 'Profile & links', icon: Settings2 },
  { key: 'content' as Page, title: 'Website content', icon: FileText }
];

function StudioMark({ avatarUrl }: { avatarUrl?: string }) {
  return (
    <span className="admin-brand">
      <span className={`admin-mark ${avatarUrl ? 'admin-mark-avatar' : ''}`}>
        {avatarUrl
          ? <img src={avatarUrl} alt="CrownDEX character profile" />
          : <>C<span>D</span>X</>
        }
      </span>
      <span>
        <strong>CROWNDEX</strong>
        <small>CONTENT STUDIO</small>
      </span>
    </span>
  );
}

export default function AdminStudio() {
  const [stage, setStage] = useState<AuthStage>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshingX, setRefreshingX] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [page, setPage] = useState<Page>('overview');
  const [mobileNav, setMobileNav] = useState(false);
  const [works, setWorks] = useState<Work[]>([]);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [inboxReady, setInboxReady] = useState(false);
  const [programs, setPrograms] = useState<CreatorProgram[]>([]);
  const [settings, setSettings] = useState<SiteSettings>(initialSettings);
  const [faviconColumnReady, setFaviconColumnReady] = useState(false);
  const [siteContent, setSiteContent] = useState<SiteContent>(() => ({ ...DEFAULT_SITE_CONTENT }));
  const [siteContentReady, setSiteContentReady] = useState(false);
  const [siteContentError, setSiteContentError] = useState('');
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [mediaSearch, setMediaSearch] = useState('');
  const [mediaFilter, setMediaFilter] = useState<'all' | MediaKind>('all');
  const [deletingMedia, setDeletingMedia] = useState<string | null>(null);
  const [videoForm, setVideoForm] = useState<VideoForm>(emptyVideo);
  const [programForm, setProgramForm] = useState<ProgramForm>(emptyProgram);
  const [showVideoForm, setShowVideoForm] = useState(false);
  const [showProgramForm, setShowProgramForm] = useState(false);
  const [uploading, setUploading] = useState<UploadTarget | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);

  const loadInboxUnread = useCallback(async () => {
    if (!backend) return;
    const { count, error } = await backend
      .from('contact_messages')
      .select('id', { count: 'exact', head: true })
      .is('read_at', null)
      .is('archived_at', null);
    if (!error) { setUnreadMessages(count ?? 0); setInboxReady(true); }
    else setInboxReady(false);
  }, []);

  const loadMedia = useCallback(async () => {
    if (!backend) return;
    setMediaLoading(true);
    setMediaError('');
    try {
      const [assets, worksResult, programsResult, settingsResult, contentResult] = await Promise.all([
        listPortfolioMedia(),
        backend.from('portfolio_works').select('id,title,video_url,thumbnail'),
        backend.from('creator_programs').select('id,name,logo_url'),
        backend.from('site_settings').select('*').eq('id', 1).maybeSingle(),
        backend.from('site_content').select('content').eq('id', 1).maybeSingle(),
      ]);

      const failed = [worksResult, programsResult, settingsResult].find(result => result.error);
      if (failed?.error) throw failed.error;
      const contentTableMissing = Boolean(contentResult.error && contentResult.error.code === '42P01');
      if (contentResult.error && !contentTableMissing) throw contentResult.error;

      const references = new Map<string, string[]>();
      const markReference = (value: unknown, label: string) => {
        const path = storageMediaPath(value);
        if (!path) return;
        const current = references.get(path) ?? [];
        if (!current.includes(label)) references.set(path, [...current, label]);
      };

      (worksResult.data ?? []).forEach(row => {
        markReference(row.video_url, `Portfolio video: ${row.title || row.id}`);
        markReference(row.thumbnail, `Portfolio cover: ${row.title || row.id}`);
      });
      (programsResult.data ?? []).forEach(row => {
        markReference(row.logo_url, `Creator program logo: ${row.name || row.id}`);
      });
      if (settingsResult.data?.avatar_url) markReference(settingsResult.data.avatar_url, 'Profile photo');
      if (settingsResult.data?.favicon_url) markReference(settingsResult.data.favicon_url, 'Browser favicon');
      const siteCopy = contentResult.data?.content as Record<string, unknown> | undefined;
      if (siteCopy) {
        markReference(siteCopy.aboutPortraitImageUrl, 'About portrait');
        markReference(siteCopy.heroShowreelPosterUrl, 'Hero showreel poster');
      }

      setMediaAssets(assets.map(asset => ({ ...asset, references: references.get(asset.path) ?? [] })));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setMediaError(`Could not load the Media Library. ${message} Confirm the existing site_content CMS migration is installed, then run supabase/crowndex_media_library_discord.sql for admin-only Storage listing and deletion permissions.`);
    } finally {
      setMediaLoading(false);
    }
  }, []);

  async function copyMediaUrl(asset: MediaAsset) {
    try {
      await navigator.clipboard.writeText(asset.url);
      setNotice(`Public URL copied for ${asset.name}.`);
    } catch {
      setNotice('Clipboard access was blocked by the browser. Open the media preview and copy its URL manually.');
    }
  }

  async function deleteMedia(asset: MediaAsset) {
    if (!backend) return;
    const draftReferences: Array<[unknown, string]> = [
      [settings.avatar_url, 'Profile photo (current editor)'],
      [settings.favicon_url, 'Browser favicon (current editor)'],
      [siteContent.aboutPortraitImageUrl, 'About portrait (current editor)'],
      [siteContent.heroShowreelPosterUrl, 'Hero showreel poster (current editor)'],
      [videoForm.video_url, 'Video project (current editor)'],
      [videoForm.thumbnail, 'Project cover (current editor)'],
      [programForm.logo_url, 'Creator program logo (current editor)'],
    ];
    const draftReference = draftReferences.find(([value]) => storageMediaPath(value) === asset.path);
    if (draftReference) {
      setNotice(`This file is selected in the current editor and cannot be deleted: ${draftReference[1]}. Save or change that field first.`);
      return;
    }
    if (asset.references.length) {
      setNotice(`This file is in use and cannot be deleted: ${asset.references.join('; ')}.`);
      return;
    }
    if (!window.confirm(`Permanently delete "${asset.name}" from Supabase Storage? This cannot be undone.`)) return;
    setDeletingMedia(asset.path);
    setNotice('');
    const { error } = await backend.storage.from('portfolio-media').remove([asset.path]);
    setDeletingMedia(null);
    if (error) {
      setNotice(`Media deletion failed: ${error.message}`);
      return;
    }
    setMediaAssets(current => current.filter(item => item.path !== asset.path));
    setNotice(`Deleted ${asset.name} from the Media Library.`);
  }

  const load = useCallback(async () => {
    if (!backend) return;
    const [v, p, s, c] = await Promise.all([
      backend.from('portfolio_works').select('*').order('sort_order'),
      backend.from('creator_programs').select('*').order('sort_order'),
      backend.from('site_settings').select('*').eq('id', 1).maybeSingle(),
      backend.from('site_content').select('content').eq('id', 1).maybeSingle()
    ]);
    if (v.error || p.error || s.error) {
      setNotice(`Unable to load studio data. ${v.error?.message || p.error?.message || s.error?.message}`);
      return;
    }
    setWorks((v.data || []) as Work[]);
    setPrograms((p.data || []) as CreatorProgram[]);
    if (s.data) {
      setFaviconColumnReady(Object.prototype.hasOwnProperty.call(s.data, 'favicon_url'));
      setSettings({ ...initialSettings, ...s.data, favicon_url: typeof s.data.favicon_url === 'string' ? s.data.favicon_url : '' } as SiteSettings);
    } else {
      setFaviconColumnReady(false);
      setSettings(initialSettings);
    }
    setSiteContentReady(!c.error);
    setSiteContentError(c.error?.message || '');
    if (!c.error) setSiteContent(c.data?.content ? normalizeSiteContent(c.data.content) : { ...DEFAULT_SITE_CONTENT });
  }, []);

  useEffect(() => {
    if (!backend) { setStage('signed-out'); return; }
    let active = true;
    async function verify() {
      if (!backend) return;
      const { data, error } = await backend.auth.getUser();
      if (!active) return;
      if (error || !data.user) { setStage('signed-out'); setUser(null); return; }
      const { data: adminRow, error: adminError } = await backend.from('admin_users').select('user_id').eq('user_id', data.user.id).maybeSingle();
      if (!active) return;
      setUser(data.user);
      setStage(!adminError && adminRow ? 'authorized' : 'not-authorized');
      if (!adminError && adminRow) void load();
    }
    void verify();
    const { data: subscription } = backend.auth.onAuthStateChange(() => { window.setTimeout(() => { if (active) void verify(); }, 0); });
    return () => { active = false; subscription.subscription.unsubscribe(); };
  }, [load]);

  useEffect(() => {
    const client = backend;
    if (stage !== 'authorized' || !client) return;
    void loadInboxUnread();
    const channel = client
      .channel('crowndex-inbox-sidebar')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'contact_messages' },
        () => { void loadInboxUnread(); },
      )
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [stage, loadInboxUnread]);

  useEffect(() => {
    if (stage === 'authorized' && page === 'media') void loadMedia();
  }, [stage, page, loadMedia]);

  async function signIn(e: FormEvent) {
    e.preventDefault();
    if (!backend) return;
    setBusy(true); setNotice('');
    const { error } = await backend.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) setNotice(error.message);
  }
  async function logOut() {
    if (!backend) return;
    await backend.auth.signOut();
    setStage('signed-out'); setUser(null); setPassword('');
  }

  async function uploadFile(e: ChangeEvent<HTMLInputElement>, dest: UploadTarget) {
    let file = e.target.files?.[0];
    e.target.value = '';
    if (!backend || !file) return;
    const isVideo = dest === 'video';
    if (dest === 'favicon' && !faviconColumnReady) {
      setNotice('Run supabase/crowndex_favicon_manager.sql in Supabase SQL Editor, then refresh Studio before uploading a favicon.');
      return;
    }
    const accepted = isVideo ? ['video/mp4', 'video/webm'] : dest === 'favicon' ? ['image/png', 'image/jpeg', 'image/webp'] : ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
    const limit = isVideo ? MAX_VIDEO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES;
    if (!accepted.includes(file.type) || file.size > limit) {
      setNotice(isVideo ? 'Choose an MP4 or WebM video up to 50 MB on Supabase Free.' : dest === 'favicon' ? 'Choose a PNG, JPG or WebP favicon image under 8 MB.' : 'Choose a JPG, PNG, WebP or AVIF image under 8 MB.');
      return;
    }
    if (dest === 'favicon') {
      try {
        file = await prepareFavicon(file);
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Could not prepare the favicon image.');
        return;
      }
    }

    setUploading(dest); setUploadProgress(0); setNotice('');
    const suffix = ({ 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' } as Record<string, string>)[file.type];
    const folder = dest === 'logo' ? 'programs' : dest === 'avatar' || dest === 'favicon' ? 'profile' : dest.startsWith('site') ? 'site' : 'works';
    const fingerprint = encodeMetadata(`${dest}|${file.name}|${file.size}|${file.lastModified}|${file.type}`).replace(/[^a-zA-Z0-9]/g, '').slice(0, 48);
    const resumeKey = `crowndex-upload-path:${fingerprint}`;
    let path = localStorage.getItem(resumeKey);
    if (!path) {
      path = `${folder}/${crypto.randomUUID()}.${suffix}`;
      localStorage.setItem(resumeKey, path);
    }

    try {
      if (isVideo && file.size > TUS_CHUNK_BYTES) {
        await uploadLargeVideoTus(file, path, resumeKey, setUploadProgress);
      } else {
        const { error } = await backend.storage.from('portfolio-media').upload(path, file, { cacheControl: '3600', contentType: file.type, upsert: false });
        if (error) throw error;
        localStorage.removeItem(resumeKey);
      }
      const publicUrl = backend.storage.from('portfolio-media').getPublicUrl(path).data.publicUrl;
      if (dest === 'video') setVideoForm(v => ({ ...v, video_url: publicUrl, source: 'uploaded' }));
      if (dest === 'thumbnail') setVideoForm(v => ({ ...v, thumbnail: publicUrl }));
      if (dest === 'logo') setProgramForm(v => ({ ...v, logo_url: publicUrl }));
      if (dest === 'avatar') setSettings(v => ({ ...v, avatar_url: publicUrl }));
      if (dest === 'favicon') setSettings(v => ({ ...v, favicon_url: publicUrl }));
      if (dest === 'siteAboutPortrait') setSiteContent(v => ({ ...v, aboutPortraitImageUrl: publicUrl }));
      if (dest === 'siteHeroPoster') setSiteContent(v => ({ ...v, heroShowreelPosterUrl: publicUrl }));
      setNotice(dest === 'favicon' ? 'Favicon uploaded. Save profile to publish it.' : dest.startsWith('site') ? 'Upload complete. Save Website Content to apply this image.' : 'Upload complete. Save the project or profile to publish it.');
      setUploadProgress(100);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const lower = message.toLowerCase();
      setNotice(lower.includes('too large') || lower.includes('file size') || lower.includes('limit') || lower.includes('413')
        ? 'Supabase rejected the file size. Check Storage → Settings and your plan: Free projects are limited to 50 MB globally.'
        : `Upload failed: ${message}`);
    } finally {
      setUploading(null);
    }
  }

  function beginVideo(item?: Work) {
    setVideoForm(item ? {
      id: item.id, title: item.title || '', description: item.description || '', category: item.category, url: item.url || '', video_url: item.video_url || '', thumbnail: item.thumbnail || '',
      featured: Boolean(item.featured), published: item.published !== false, source: item.video_url ? 'uploaded' : 'x'
    } : emptyVideo());
    setShowVideoForm(true); setNotice(''); setPage('videos');
  }

  async function refreshXMetrics(workId?: string, afterSave = false) {
    if (!backend || refreshingX) return;
    setRefreshingX(workId || 'all');
    setNotice(afterSave ? 'Video project saved. Refreshing X metrics…' : '');

    try {
      const { data, error } = await backend.functions.invoke('refresh-x-metrics', {
        body: workId ? { workId } : { all: true }
      });
      if (error) throw error;

      const refreshed = Array.isArray(data?.refreshed) ? data.refreshed.length : 0;
      const failed = Array.isArray(data?.failed) ? data.failed : [];
      if (failed.length) {
        const detail = typeof failed[0]?.error === 'string' ? ` ${failed[0].error}` : '';
        setNotice(`${afterSave ? 'Video project saved. ' : ''}${refreshed} refreshed, ${failed.length} failed.${detail}`);
      } else if (refreshed) {
        setNotice(`${afterSave ? 'Video project saved. ' : ''}X metrics refreshed for ${refreshed} project${refreshed === 1 ? '' : 's'}.`);
      } else {
        setNotice('No X-linked projects were available to refresh.');
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Request failed.';
      setNotice(`${afterSave ? 'Video project saved. ' : ''}X metrics refresh failed. ${detail}`);
    } finally {
      try { await load(); } finally { setRefreshingX(null); }
    }
  }

  async function saveVideo(e: FormEvent) {
    e.preventDefault();
    if (!backend) return;
    const title = videoForm.title.trim();
    const category = videoForm.category.trim();
    if (!title || !category) { setNotice('Title and category are required.'); return; }
    if (videoForm.source === 'x' && !validXUrl(videoForm.url)) { setNotice('Paste a full https://x.com/handle/status/123456789 X post URL.'); return; }
    if (videoForm.source === 'uploaded' && !validHttps(videoForm.video_url)) { setNotice('Upload an MP4/WebM video before saving.'); return; }
    if (videoForm.source === 'uploaded' && videoForm.url.trim() && !validXUrl(videoForm.url)) { setNotice('The optional X post link must be a full https://x.com/handle/status/123456789 URL.'); return; }
    if (videoForm.thumbnail && !validHttps(videoForm.thumbnail) && !videoForm.thumbnail.startsWith('/assets/')) { setNotice('Cover image must be uploaded or use a local /assets/ image path.'); return; }
    setBusy(true); setNotice('');
    const record = {
      id: videoForm.id || `cdx-${crypto.randomUUID()}`,
      title, description: videoForm.description.trim(), category, url: videoForm.url.trim(), video_url: videoForm.source === 'uploaded' ? videoForm.video_url : '',
      thumbnail: videoForm.thumbnail, featured: videoForm.featured, published: videoForm.published,
      sort_order: videoForm.id ? (works.find(w => w.id === videoForm.id)?.sort_order ?? works.length) : works.length
    };
    try {
      const { error } = await backend.from('portfolio_works').upsert(record, { onConflict: 'id' });
      if (error) { setNotice(error.message); return; }

      setShowVideoForm(false);
      setVideoForm(emptyVideo());
      if (record.url) {
        await refreshXMetrics(record.id, true);
      } else {
        setNotice('Video project saved successfully.');
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function deleteVideo(work: Work) {
    if (!backend || !window.confirm(`Delete "${work.title || work.id}" from your portfolio? Uploaded files will remain in Storage.`)) return;
    setBusy(true);
    const { error } = await backend.from('portfolio_works').delete().eq('id', work.id);
    setBusy(false); setNotice(error ? error.message : 'Project deleted.'); if (!error) await load();
  }
  async function toggleVideo(work: Work) {
    if (!backend) return;
    const { error } = await backend.from('portfolio_works').update({ published: work.published === false }).eq('id', work.id);
    setNotice(error ? error.message : 'Visibility updated.'); if (!error) await load();
  }
  async function reorder(table: 'portfolio_works' | 'creator_programs', rows: Array<{id:string; sort_order:number}>, at: number, direction: -1 | 1) {
    if (!backend) return;
    const other = at + direction;
    if (other < 0 || other >= rows.length) return;
    // Normalize positions to handle legacy/unordered data safely.
    setBusy(true);
    const ordered = [...rows];
    [ordered[at], ordered[other]] = [ordered[other], ordered[at]];
    for (let i = 0; i < ordered.length; i++) {
      const { error } = await backend.from(table).update({ sort_order: i }).eq('id', ordered[i].id);
      if (error) { setNotice(error.message); break; }
    }
    setBusy(false); await load();
  }
  function beginProgram(item?: CreatorProgram) {
    setProgramForm(item ? { id:item.id, name:item.name, role:item.role, description:item.description, url:item.url, logo_url:item.logo_url, published:item.published !== false } : emptyProgram());
    setShowProgramForm(true); setNotice(''); setPage('programs');
  }
  async function saveProgram(e: FormEvent) {
    e.preventDefault(); if (!backend) return;
    if (!programForm.name.trim()) { setNotice('Creator program name is required.'); return; }
    if (programForm.url && !validHttps(programForm.url)) { setNotice('Program website must be an HTTPS URL.'); return; }
    setBusy(true); setNotice('');
    const record = { id: programForm.id || crypto.randomUUID(), name:programForm.name.trim(), role:programForm.role.trim(), description:programForm.description.trim(), url:programForm.url.trim(), logo_url:programForm.logo_url, published:programForm.published, sort_order:programForm.id ? (programs.find(p => p.id === programForm.id)?.sort_order ?? programs.length) : programs.length };
    const { error } = await backend.from('creator_programs').upsert(record, { onConflict: 'id' });
    setBusy(false);
    if (error) { setNotice(error.message); return; }
    setShowProgramForm(false); setProgramForm(emptyProgram()); setNotice('Creator program saved.'); await load();
  }
  async function deleteProgram(program: CreatorProgram) {
    if (!backend || !window.confirm(`Remove "${program.name}" from your site?`)) return;
    setBusy(true);
    const { error } = await backend.from('creator_programs').delete().eq('id', program.id);
    setBusy(false); setNotice(error ? error.message : 'Program removed.'); if (!error) await load();
  }
  async function toggleProgram(program: CreatorProgram) {
    if (!backend) return;
    const { error } = await backend.from('creator_programs').update({ published: !program.published }).eq('id', program.id);
    setNotice(error ? error.message : 'Visibility updated.'); if (!error) await load();
  }
  async function saveSettings(e: FormEvent) {
    e.preventDefault(); if (!backend) return;
    if (!validXUrl(settings.x_profile + '/status/123456789')) { // validates handle and HTTPS without accepting arbitrary domains
      setNotice('Enter your full X profile URL, for example https://x.com/_CrownDEX.'); return;
    }
    if (settings.telegram_url && !validHttps(settings.telegram_url)) { setNotice('Telegram link must use HTTPS.'); return; }
    if (settings.discord_url && !validDiscordProfileUrl(settings.discord_url)) { setNotice('Enter a personal Discord profile URL such as https://discord.com/users/123456789012345678. Server invite links are not accepted.'); return; }
    setBusy(true);
    const settingsPayload = { ...settings };
    if (!faviconColumnReady) delete (settingsPayload as Partial<SiteSettings>).favicon_url;
    const { error } = await backend.from('site_settings').upsert(settingsPayload, { onConflict: 'id' });
    setBusy(false); setNotice(error ? error.message : 'Profile updated. Changes will appear on the public site.');
    if (!error) await load();
  }

  async function saveSiteContent(e: FormEvent) {
    e.preventDefault();
    if (!backend) return;
    if (!siteContentReady) {
      setNotice('The Website Content database migration has not been applied yet. Run supabase/site_content_migration.sql in the Supabase SQL Editor first.');
      return;
    }
    if (siteContent.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(siteContent.contactEmail.trim())) {
      setNotice('Enter a valid contact recipient email or leave the field blank.');
      return;
    }
    for (const [label, value] of [['About portrait image', siteContent.aboutPortraitImageUrl], ['Hero showreel poster', siteContent.heroShowreelPosterUrl]] as const) {
      if (value && !validHttps(value)) { setNotice(`${label} must be an HTTPS URL. Upload an image or paste a public HTTPS URL.`); return; }
    }
    setBusy(true); setNotice('');
    const { error } = await backend.from('site_content').upsert({ id: 1, content: siteContent, updated_at: new Date().toISOString() }, { onConflict: 'id' });
    setBusy(false);
    setNotice(error ? `Website content was not saved. ${error.message}` : 'Website content saved. The public site will use the new copy after refresh.');
    if (!error) await load();
  }

  if (!backend) return <div className="admin-login-shell"><div className="admin-login-panel"><StudioMark/><div className="admin-lock-icon"><Settings2 size={31}/></div><h1>Studio not connected.</h1><p>Your local portfolio still works. To activate the real admin panel, connect the existing Supabase project using the approved local setup instructions. Do not run an unverified schema file against an existing production database.</p><a className="admin-primary-link" href="/">← Back to portfolio</a></div></div>;
  if (stage === 'loading') return <div className="admin-login-shell"><div className="admin-loading"><LoaderCircle className="admin-spinner" size={28}/> Verifying studio access…</div></div>;
  if (stage === 'signed-out') return <div className="admin-login-shell"><form className="admin-login-panel" onSubmit={signIn}><StudioMark/><div className="admin-lock-icon"><LockKeyhole size={30}/></div><span className="admin-eyebrow">PRIVATE / CONTENT MANAGEMENT</span><h1>Welcome back.</h1><p>Secure entry to the CrownDEX content studio. Only approved administrators can edit the public site.</p><label htmlFor="admin-email">Email address</label><input id="admin-email" type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" placeholder="you@example.com"/><label htmlFor="admin-password">Password</label><div className="admin-password-row"><input id="admin-password" type={showPassword ? 'text':'password'} value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" placeholder="••••••••"/><button type="button" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? 'Hide password':'Show password'}>{showPassword ? <EyeOff size={18}/> : <Eye size={18}/>}</button></div>{notice && <p role="alert" className="admin-error">{notice}</p>}<button className="admin-action" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Enter the studio'} <ArrowRight size={18}/></button><a className="admin-back" href="/"><ArrowLeft size={15}/> Back to portfolio</a></form></div>;
  if (stage === 'not-authorized') return <div className="admin-login-shell"><div className="admin-login-panel"><StudioMark/><ShieldCheck size={37}/><h1>Access restricted.</h1><p>This account is signed in, but it is not on the approved CrownDEX administrator list.</p><button className="admin-action" onClick={logOut}>Sign out <LogOut size={17}/></button></div></div>;

  const published = works.filter(w => w.published !== false).length;
  const livePrograms = programs.filter(p => p.published !== false).length;
  const currentTab = sidebar.find(t => t.key === page)?.title || 'Overview';
  const filteredMediaAssets = mediaAssets.filter(asset => (mediaFilter === 'all' || asset.kind === mediaFilter) && `${asset.name} ${asset.path}`.toLowerCase().includes(mediaSearch.trim().toLowerCase()));
  const mediaImageCount = mediaAssets.filter(asset => asset.kind === 'image').length;
  const mediaVideoCount = mediaAssets.filter(asset => asset.kind === 'video').length;
  return <div className="admin-shell">
    <aside className={`admin-sidebar ${mobileNav ? 'admin-sidebar-open':''}`} aria-label="Studio navigation"><div className="admin-sidebar-top"><StudioMark avatarUrl={siteContent.aboutPortraitImageUrl || settings.avatar_url} /><button className="admin-sidebar-close" onClick={() => setMobileNav(false)} aria-label="Close sidebar"><X/></button></div><div className="admin-side-label">WORKSPACE</div><nav>{sidebar.map(item => <button key={item.key} className={`admin-navitem ${page === item.key ? 'admin-nav-active':''}`} onClick={() => { setPage(item.key); setMobileNav(false); setNotice(''); setShowVideoForm(false); setShowProgramForm(false); }}><item.icon size={19}/>{item.title}{item.key === 'inbox' && inboxReady && unreadMessages > 0 && <span className="admin-nav-count">{unreadMessages > 99 ? '99+' : unreadMessages}</span>}<ArrowUpRight className="admin-nav-arrow" size={15}/></button>)}</nav><div className="admin-sidebar-foot"><div><span className="admin-online-dot"/> SUPABASE CONNECTED</div><a href="/" target="_blank" rel="noopener noreferrer"><Eye size={17}/> View live portfolio <ArrowUpRight size={15}/></a><button onClick={logOut}><LogOut size={17}/> Sign out</button></div></aside>
    {mobileNav && <button aria-label="Close navigation" className="admin-backdrop" onClick={() => setMobileNav(false)}/>}
    <div className="admin-main"><header className="admin-topbar"><div className="admin-top-left"><button className="admin-mobile-toggle" aria-label="Open studio navigation" onClick={() => setMobileNav(true)}><Menu size={23}/></button><span className="admin-breadcrumb">STUDIO <span>/</span> {currentTab.toUpperCase()}</span></div><div className="admin-top-right"><button className="admin-top-refresh" type="button" onClick={() => { void load(); void loadInboxUnread(); if (page === 'media') void loadMedia(); }} title="Refresh studio data"><RefreshCw size={14}/> Refresh</button><span className="admin-user">{user?.email}</span><a href="/" target="_blank" rel="noopener noreferrer">Live site <ArrowUpRight size={16}/></a></div></header>
    <main className="admin-content"><div className="admin-heading"><div><span className="admin-eyebrow">CROWNDEX / CONTROL ROOM</span><h1>{page === 'overview' ? 'Your creative universe.' : currentTab}</h1><p>{page === 'overview' ? 'Manage films, creator programs and your profile.' : page === 'videos' ? 'Upload films, set covers and arrange your reel.' : page === 'media' ? 'Browse every image and video stored in your portfolio bucket.' : page === 'programs' ? 'Manage your verified creator memberships.' : page === 'identity' ? 'Update your photo, biography, social links and browser favicon.' : page === 'inbox' ? 'Read and manage enquiries sent through your public contact form.' : 'Edit the public website copy, imagery and section labels without changing source code.'}</p></div>{page === 'videos' && !showVideoForm && <button className="admin-action admin-heading-action" onClick={() => beginVideo()}><Plus size={18}/> Add project</button>}{page === 'programs' && !showProgramForm && <button className="admin-action admin-heading-action" onClick={() => beginProgram()}><Plus size={18}/> Add program</button>}{page === 'media' && <button className="admin-action admin-heading-action" onClick={() => void loadMedia()} disabled={mediaLoading}><RefreshCw size={16}/> Refresh library</button>}</div>
    {notice && <div className="admin-notice" role="status"><Sparkles size={16}/><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss notice"><X size={17}/></button></div>}

    {page === 'overview' && <><section className="admin-stat-grid"><div className="admin-stat"><span><Film size={20}/> PORTFOLIO</span><strong>{works.length.toString().padStart(2,'0')}</strong><small>{published} published / {works.length-published} drafts</small></div><div className="admin-stat"><span><Users size={20}/> CREATOR PROGRAMS</span><strong>{programs.length.toString().padStart(2,'0')}</strong><small>{livePrograms} visible on the public site</small></div><div className="admin-stat"><span><ShieldCheck size={20}/> ACCESS</span><strong className="admin-stat-word">PRIVATE</strong><small>Protected by Supabase authentication + RLS</small></div></section><section className="admin-overview-grid"><article className="admin-panel"><span className="admin-eyebrow">QUICK ACTIONS</span><h2>Keep the momentum.</h2><div className="admin-quick-actions"><button onClick={() => beginVideo()}><Clapperboard size={22}/><span><strong>Publish a new film</strong><small>X post plus an MP4 / WebM preview</small></span><ArrowUpRight size={19}/></button><button onClick={() => setPage('media')}><FolderOpen size={22}/><span><strong>Browse media library</strong><small>Review uploads, copy URLs and remove unused files</small></span><ArrowUpRight size={19}/></button><button onClick={() => beginProgram()}><Users size={22}/><span><strong>Add a creator program</strong><small>Name, role, badge and website link</small></span><ArrowUpRight size={19}/></button><button onClick={() => setPage('identity')}><Settings2 size={22}/><span><strong>Refresh your story</strong><small>Creator bio and contact links</small></span><ArrowUpRight size={19}/></button><button onClick={() => setPage('content')}><FileText size={22}/><span><strong>Edit website content</strong><small>Home, services, contact, footer and visuals</small></span><ArrowUpRight size={19}/></button><button onClick={() => setPage('inbox')}><Inbox size={22}/><span><strong>Open your inbox</strong><small>{inboxReady ? `${unreadMessages} unread ${unreadMessages === 1 ? 'enquiry' : 'enquiries'} waiting` : 'View and manage website enquiries'}</small></span><ArrowUpRight size={19}/></button></div></article><article className="admin-panel admin-overview-note"><span className="admin-eyebrow">PUBLISHING STATUS</span><div className="admin-orbit-icon"><Sparkles size={42}/></div><h2>Changes appear live.</h2><p>New projects and program edits are saved to your secure database. Your published portfolio fetches them from Supabase without a Git push or Cloudflare code deployment.</p><p className="admin-muted">Only published items are visible to visitors. Keep drafts private while you refine them.</p></article></section></>}

    {page === 'inbox' && <AdminInbox onUnreadChange={setUnreadMessages} />}

    {page === 'media' && <section className="admin-media-library">
      <div className="admin-media-intro">
        <div className="admin-media-intro-icon"><FolderOpen size={24}/></div>
        <div><span className="admin-eyebrow">SUPABASE STORAGE / PORTFOLIO-MEDIA</span><h2>Your creative assets, in one place.</h2><p>Browse the images and videos already uploaded through CrownDEX Studio. Files currently used by the website are protected from accidental deletion.</p></div>
        <button className="admin-outline" type="button" onClick={() => void loadMedia()} disabled={mediaLoading}><RefreshCw size={15}/> Refresh</button>
      </div>

      {mediaError && <div className="admin-migration-note admin-media-error"><div><ShieldCheck size={20}/><strong>Storage access needs attention</strong></div><p>{mediaError}</p><p>Run <code>supabase/crowndex_media_library_discord.sql</code> in Supabase Dashboard → SQL Editor using your existing project. This adds admin-only listing and deletion permissions and the Discord profile field; it does not replace existing policies or content tables.</p></div>}

      <div className="admin-media-stats">
        <div><span>TOTAL ASSETS</span><strong>{mediaAssets.length.toString().padStart(2, '0')}</strong></div>
        <div><span>IMAGES</span><strong>{mediaImageCount.toString().padStart(2, '0')}</strong></div>
        <div><span>VIDEOS</span><strong>{mediaVideoCount.toString().padStart(2, '0')}</strong></div>
        <div><span>PROTECTED</span><strong>{mediaAssets.filter(asset => asset.references.length > 0).length.toString().padStart(2, '0')}</strong></div>
      </div>

      <div className="admin-media-controls">
        <label className="admin-media-search"><Search size={17}/><input type="search" value={mediaSearch} onChange={event => setMediaSearch(event.target.value)} placeholder="Search file name or folder…" aria-label="Search media files"/></label>
        <div className="admin-media-filters" role="group" aria-label="Filter media type">
          {(['all', 'image', 'video'] as const).map(filter => <button key={filter} type="button" className={mediaFilter === filter ? 'active' : ''} aria-pressed={mediaFilter === filter} onClick={() => setMediaFilter(filter)}>{filter === 'all' ? 'All files' : filter === 'image' ? 'Images' : 'Videos'}</button>)}
        </div>
        <span className="admin-media-result-count">{filteredMediaAssets.length} shown</span>
      </div>

      {mediaLoading && <div className="admin-media-loading"><LoaderCircle className="admin-spinner" size={20}/> Scanning portfolio storage…</div>}
      {!mediaLoading && !mediaError && mediaAssets.length === 0 && <div className="admin-empty admin-media-empty"><FolderOpen size={26}/><strong>Your media library is empty.</strong><span>Upload a video, cover, profile photo or website image through the existing Studio editors. It will appear here automatically.</span></div>}
      {!mediaLoading && mediaAssets.length > 0 && filteredMediaAssets.length === 0 && <div className="admin-empty admin-media-empty">No media matches this search or filter.</div>}

      {!mediaLoading && filteredMediaAssets.length > 0 && <div className="admin-media-grid">
        {filteredMediaAssets.map(asset => <article className="admin-media-card" key={asset.path}>
          <div className="admin-media-preview">
            {asset.kind === 'video'
              ? <video src={asset.url} muted playsInline preload="metadata" controls aria-label={`Preview ${asset.name}`}/>
              : <img src={asset.url} alt={asset.name} loading="lazy"/>}
            <span className={`admin-media-kind admin-media-kind-${asset.kind}`}>{asset.kind === 'video' ? <Film size={12}/> : <ImageIcon size={12}/>} {asset.kind}</span>
          </div>
          <div className="admin-media-card-copy">
            <strong title={asset.name}>{asset.name}</strong>
            <small title={asset.path}>{asset.path}</small>
            <div className="admin-media-meta"><span>{formatMediaSize(asset.size)}</span><span>{formatMediaDate(asset.createdAt)}</span></div>
            {asset.references.length > 0
              ? <div className="admin-media-protected"><ShieldCheck size={14}/><span>In use · {asset.references.join(' · ')}</span></div>
              : <div className="admin-media-unused"><Check size={14}/> Not currently referenced</div>}
          </div>
          <div className="admin-media-actions">
            <button type="button" className="admin-media-copy" onClick={() => void copyMediaUrl(asset)}><Copy size={14}/> Copy URL</button>
            <button type="button" className="admin-media-delete" onClick={() => void deleteMedia(asset)} disabled={asset.references.length > 0 || deletingMedia === asset.path || mediaLoading} title={asset.references.length ? `In use: ${asset.references.join(', ')}` : 'Permanently delete this storage file'}>{deletingMedia === asset.path ? <LoaderCircle className="admin-spinner" size={14}/> : <Trash2 size={14}/>} {asset.references.length ? 'In use' : 'Delete'}</button>
          </div>
        </article>)}
      </div>}
    </section>}

    {page === 'videos' && <>
    {showVideoForm ? <form className="admin-panel admin-editor" onSubmit={saveVideo}><div className="admin-form-head"><div><span className="admin-eyebrow">PROJECT EDITOR</span><h2>{videoForm.id ? 'Edit project' : 'New cinematic project'}</h2></div><button className="admin-icon-button" type="button" onClick={() => setShowVideoForm(false)} aria-label="Close editor"><X/></button></div>
      <div className="admin-form-grid"><div className="admin-fields"><label>Project title<input required maxLength={160} value={videoForm.title} onChange={e => setVideoForm(v=>({...v,title:e.target.value}))} placeholder="A cinematic world in 30 seconds"/></label><label>Project description<textarea rows={3} maxLength={700} value={videoForm.description} onChange={e => setVideoForm(v=>({...v,description:e.target.value}))} placeholder="A short description shown with this project…"/></label><label>Category<select required value={videoForm.category} onChange={e => setVideoForm(v=>({...v,category:e.target.value}))} aria-label="Project category">
                {!VIDEO_CATEGORIES.some(item => item === videoForm.category) && videoForm.category.trim() && <option value={videoForm.category}>{videoForm.category} (existing category)</option>}
                {VIDEO_CATEGORIES.map(item => <option key={item} value={item}>{item}</option>)}
              </select><small>Select the category for public portfolio filters and matching Services video previews.</small></label><span className="admin-field-label">Video source</span><div className="admin-source-tabs"><button className={videoForm.source==='x' ? 'selected':''} type="button" onClick={() => setVideoForm(v=>({...v,source:'x'}))}>X post URL</button><button className={videoForm.source==='uploaded' ? 'selected':''} type="button" onClick={() => setVideoForm(v=>({...v,source:'uploaded'}))}>Upload video</button></div>{videoForm.source === 'x' ? <label>Full X post URL<input type="url" required value={videoForm.url} onChange={e => setVideoForm(v=>({...v,url:e.target.value}))} placeholder="https://x.com/_CrownDEX/status/..."/><small>The official X player will be used on the public site.</small></label> : <><div className="admin-upload-box"><FolderUp size={23}/><strong>MP4 or WebM upload</strong><small>Up to 50 MB on Supabase Free · resumable upload · muted previews play in view.</small><input type="file" accept="video/mp4,video/webm" onChange={e => void uploadFile(e,'video')} disabled={Boolean(uploading)}/>{uploading === 'video' && <div className="admin-upload-progress" aria-live="polite"><span><i style={{ width: `${uploadProgress}%` }}/></span><small>{uploadProgress}%</small></div>}</div>{videoForm.video_url && <p className="admin-file-ready"><Check size={15}/> Video ready</p>}<label>Original X post URL (optional)<input type="url" value={videoForm.url} onChange={e => setVideoForm(v=>({...v,url:e.target.value}))} placeholder="https://x.com/_CrownDEX/status/..."/><small>Keep the original post linked beside your uploaded film.</small></label></>}<label>Optional project cover image<div className="admin-upload-box admin-upload-small"><ImageIcon size={21}/><span>Choose JPG, PNG, WebP or AVIF · up to 8 MB</span><input ref={uploadInput} type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={e => void uploadFile(e,'thumbnail')} disabled={Boolean(uploading)}/></div></label><div className="admin-check-row"><label><input type="checkbox" checked={videoForm.featured} onChange={e => setVideoForm(v=>({...v,featured:e.target.checked}))}/> Featured on homepage</label><label><input type="checkbox" checked={videoForm.published} onChange={e => setVideoForm(v=>({...v,published:e.target.checked}))}/> Publish immediately</label></div></div><div className="admin-preview"><span className="admin-eyebrow">LIVE COVER PREVIEW</span><div className="admin-preview-art" style={videoForm.thumbnail ? {backgroundImage:`url("${videoForm.thumbnail}")`} : undefined}>{!videoForm.thumbnail && <><span>CDX / 2026</span><strong>{videoForm.title || 'YOUR NEXT FILM'}</strong><small>THE NEXT CHAPTER</small></>}</div><p>Used as the film poster before playback.</p></div></div><div className="admin-form-actions"><button type="button" className="admin-outline" onClick={() => setShowVideoForm(false)}>Cancel</button><button className="admin-action" disabled={busy || Boolean(refreshingX) || Boolean(uploading)} type="submit">{busy ? <LoaderCircle className="admin-spinner" size={16}/> : <Save size={17}/>} Save project</button></div>
    </form> : <div className="admin-panel"><div className="admin-list-head"><span>{works.length} PROJECT{works.length === 1 ? '' : 'S'}</span><small>Use arrows to change display order. Drafts remain private.</small><button className="admin-outline" type="button" disabled={busy || Boolean(refreshingX) || !works.some(work => Boolean(work.url))} onClick={() => void refreshXMetrics()}><RefreshCw size={15} className={refreshingX === 'all' ? 'admin-spinner' : undefined}/> {refreshingX === 'all' ? 'Refreshing…' : 'Refresh X metrics'}</button></div>{works.length === 0 && <div className="admin-empty">No projects yet. Add your first film using the button above.</div>}{works.map((work,i) => <div className="admin-list-row" key={work.id}><div className="admin-thumb">{work.thumbnail ? <img src={work.thumbnail} alt=""/> : <Film size={20}/>}</div><div className="admin-list-copy"><strong>{work.title || `AI Project ${i+1}`}</strong><span>{work.category} · {work.video_url ? 'Uploaded video' : 'X video'} {work.featured && ' · Featured'}</span></div><span className={`admin-status ${work.published===false ? 'admin-status-draft' : ''}`}>{work.published===false ? 'DRAFT':'LIVE'}</span><div className="admin-row-actions">{work.url && <button type="button" disabled={busy || Boolean(refreshingX)} title={work.x_metrics_fetched_at ? `Last refreshed ${formatMediaDate(work.x_metrics_fetched_at)}` : 'Refresh X metrics'} aria-label={`Refresh X metrics for ${work.title || 'project'}`} onClick={() => void refreshXMetrics(work.id)}><RefreshCw size={17} className={refreshingX === work.id ? 'admin-spinner' : undefined}/></button>}<button disabled={busy || i===0} title="Move up" aria-label={`Move ${work.title} up`} onClick={() => void reorder('portfolio_works', works.map((w,j)=>({id:w.id,sort_order:w.sort_order??j})),i,-1)}><ArrowUp size={17}/></button><button disabled={busy || i===works.length-1} title="Move down" aria-label={`Move ${work.title} down`} onClick={() => void reorder('portfolio_works',works.map((w,j)=>({id:w.id,sort_order:w.sort_order??j})),i,1)}><ArrowDown size={17}/></button><button title="Edit" aria-label={`Edit ${work.title}`} onClick={() => beginVideo(work)}><Pencil size={17}/></button><button title={work.published === false ? 'Publish' : 'Unpublish'} aria-label={`Change ${work.title} visibility`} onClick={() => void toggleVideo(work)}>{work.published===false ? <Eye size={17}/> : <EyeOff size={17}/>}</button><button className="admin-delete" title="Delete" aria-label={`Delete ${work.title}`} onClick={() => void deleteVideo(work)}><Trash2 size={17}/></button></div></div>)}</div>}
    </>}

    {page === 'programs' && <>
    {showProgramForm ? <form className="admin-panel admin-editor" onSubmit={saveProgram}><div className="admin-form-head"><div><span className="admin-eyebrow">CREATOR PROGRAM EDITOR</span><h2>{programForm.id ? 'Edit membership' : 'New creator program'}</h2></div><button className="admin-icon-button" type="button" onClick={() => setShowProgramForm(false)} aria-label="Close editor"><X/></button></div><div className="admin-form-grid"><div className="admin-fields"><label>Program or brand name<input required maxLength={130} value={programForm.name} onChange={e => setProgramForm(p=>({...p,name:e.target.value}))} placeholder="Enter your real creator program"/></label><label>Your role / membership name<input maxLength={110} value={programForm.role} onChange={e => setProgramForm(p=>({...p,role:e.target.value}))} placeholder="Creator Ambassador"/></label><label>Short description<textarea rows={4} maxLength={500} value={programForm.description} onChange={e => setProgramForm(p=>({...p,description:e.target.value}))} placeholder="Describe your actual involvement…"/></label><label>Optional official website<input type="url" value={programForm.url} onChange={e => setProgramForm(p=>({...p,url:e.target.value}))} placeholder="https://..."/></label><label>Optional program logo<div className="admin-upload-box admin-upload-small"><ImageIcon size={20}/><span>Upload approved logo / badge image</span><input type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={e=>void uploadFile(e,'logo')} disabled={Boolean(uploading)}/></div></label><label className="admin-single-check"><input type="checkbox" checked={programForm.published} onChange={e => setProgramForm(p=>({...p,published:e.target.checked}))}/> Display on the website</label></div><div className="admin-preview admin-program-preview"><span className="admin-eyebrow">PREVIEW</span><div className="admin-preview-program">{programForm.logo_url ? <img src={programForm.logo_url} alt=""/> : <Sparkles size={28}/>}<div><small>{programForm.role || 'CREATOR PROGRAM'}</small><strong>{programForm.name || 'Your program name'}</strong><p>{programForm.description || 'Describe your genuine partnership or membership.'}</p></div></div><p>Only add genuine memberships and programs. You can always unpublish or remove them.</p></div></div><div className="admin-form-actions"><button type="button" className="admin-outline" onClick={() => setShowProgramForm(false)}>Cancel</button><button className="admin-action" disabled={busy || Boolean(uploading)} type="submit"><Save size={17}/> Save program</button></div></form> : <div className="admin-panel"><div className="admin-list-head"><span>{programs.length} PROGRAM{programs.length === 1 ? '' : 'S'}</span><small>Add only verified memberships; unpublished records stay hidden.</small></div>{programs.length===0 && <div className="admin-empty">No creator programs listed yet. Add your first confirmed program using the button above.</div>}{programs.map((p,i) => <div className="admin-list-row" key={p.id}><div className="admin-thumb">{p.logo_url ? <img src={p.logo_url} alt=""/> : <Users size={20}/>}</div><div className="admin-list-copy"><strong>{p.name}</strong><span>{p.role || 'Creator program'}</span></div><span className={`admin-status ${!p.published ? 'admin-status-draft':''}`}>{p.published?'LIVE':'HIDDEN'}</span><div className="admin-row-actions"><button disabled={busy || i===0} aria-label={`Move ${p.name} up`} onClick={()=>void reorder('creator_programs',programs,i,-1)}><ArrowUp size={17}/></button><button disabled={busy || i===programs.length-1} aria-label={`Move ${p.name} down`} onClick={()=>void reorder('creator_programs',programs,i,1)}><ArrowDown size={17}/></button><button aria-label={`Edit ${p.name}`} onClick={()=>beginProgram(p)}><Pencil size={17}/></button><button aria-label={`Change visibility of ${p.name}`} onClick={()=>void toggleProgram(p)}>{p.published ? <EyeOff size={17}/> : <Eye size={17}/>}</button><button className="admin-delete" aria-label={`Remove ${p.name}`} onClick={()=>void deleteProgram(p)}><Trash2 size={17}/></button></div></div>)}</div>}
    </>}

    {page === 'content' && <form className="admin-site-content-form" onSubmit={saveSiteContent}>
      {!siteContentReady && <div className="admin-migration-note"><div><ShieldCheck size={21}/><strong>One-time database update required</strong></div><p>The existing admin and portfolio are still working. To save editable website copy, run the new additive migration <code>supabase/site_content_migration.sql</code> in Supabase Dashboard → SQL Editor. It creates one JSONB content row, adds an editable description field to portfolio projects, and extends the existing admin-only upload policy for the <code>site/</code> media folder. It does not replace your existing tables or authentication.</p>{siteContentError && <small>Database response: {siteContentError}</small>}</div>}
      <div className="admin-content-toolbar"><div><span className="admin-eyebrow">LIVE WEBSITE CMS</span><h2>Every section, one editor.</h2><p>Changes are stored in Supabase and appear on the public site after refresh. Portfolio videos and creator programs remain in their existing modules.</p></div><a className="admin-outline admin-preview-site" href="/" target="_blank" rel="noopener noreferrer"><Eye size={16}/> Preview website <ArrowUpRight size={15}/></a></div>
      {siteContentGroups.map((group, index) => <details className="admin-content-group" key={group.title} open={index === 0}>
        <summary><span><strong>{group.title}</strong><small>{group.description}</small></span><span className="admin-content-count">{group.fields.length} fields</span></summary>
        <div className="admin-content-fields">
          {group.fields.map(field => <label className={field.multiline ? 'admin-content-field admin-content-field-wide' : 'admin-content-field'} key={field.key}>{field.label}
            {field.multiline ? <textarea rows={3} value={siteContent[field.key]} onChange={e => setSiteContent(v => ({ ...v, [field.key]: e.target.value }))} /> : <input type={field.inputType || 'text'} value={siteContent[field.key]} onChange={e => setSiteContent(v => ({ ...v, [field.key]: e.target.value }))} />}
          </label>)}
        </div>
      </details>)}
      <section className="admin-panel admin-content-media-panel">
        <div className="admin-form-head"><div><span className="admin-eyebrow">MEDIA & VISUALS</span><h2>Change your images.</h2><p>Upload an about portrait or a showreel poster. Portfolio video files and project covers are still managed under Portfolio & videos.</p></div><ImageIcon size={25}/></div>
        <div className="admin-content-media-grid">
          <div className="admin-content-media-card"><label>About / Studio portrait URL<input type="url" value={siteContent.aboutPortraitImageUrl} onChange={e => setSiteContent(v => ({ ...v, aboutPortraitImageUrl: e.target.value }))} placeholder="https://…" /></label><div className="admin-upload-box admin-upload-small"><ImageIcon size={20}/><span>Upload Studio portrait · JPG, PNG, WebP or AVIF · up to 8 MB</span><input type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={e => void uploadFile(e, 'siteAboutPortrait')} disabled={Boolean(uploading) || !siteContentReady} /></div>{siteContent.aboutPortraitImageUrl && <img className="admin-content-media-preview" src={siteContent.aboutPortraitImageUrl} alt="Studio portrait preview"/>}</div>
          <div className="admin-content-media-card"><label>Hero showreel poster URL<input type="url" value={siteContent.heroShowreelPosterUrl} onChange={e => setSiteContent(v => ({ ...v, heroShowreelPosterUrl: e.target.value }))} placeholder="https://…" /></label><div className="admin-upload-box admin-upload-small"><ImageIcon size={20}/><span>Upload showreel poster · JPG, PNG, WebP or AVIF · up to 8 MB</span><input type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={e => void uploadFile(e, 'siteHeroPoster')} disabled={Boolean(uploading) || !siteContentReady} /></div>{siteContent.heroShowreelPosterUrl && <img className="admin-content-media-preview" src={siteContent.heroShowreelPosterUrl} alt="Showreel poster preview"/>}</div>
        </div>
        {uploading && <div className="admin-upload-progress"><span><i style={{width:`${uploadProgress}%`}}/></span><small>{uploadProgress}%</small></div>}
        <div className="admin-content-media-note"><Film size={17}/> To change the actual showreel video, open <button type="button" onClick={() => setPage('videos')}>Portfolio & videos</button>, upload an MP4/WebM or edit an existing project, and mark it featured. Keep videos within the existing 50 MB package limit.</div>
      </section>
      <div className="admin-form-actions"><button type="button" className="admin-outline" onClick={() => setSiteContent({ ...DEFAULT_SITE_CONTENT })}>Restore default copy</button><button className="admin-action" type="submit" disabled={busy || Boolean(uploading) || !siteContentReady}>{busy ? <LoaderCircle className="admin-spinner" size={16}/> : <Save size={17}/>} Save website content</button></div>
    </form>}

    {page === 'identity' && <form className="admin-panel admin-editor admin-identity" onSubmit={saveSettings}><div className="admin-form-head"><div><span className="admin-eyebrow">PROFILE</span><h2>Identity & links.</h2></div><Sparkles size={24}/></div><div className="admin-identity-layout"><div className="admin-fields"><label>Profile photo<div className="admin-avatar-upload"><div className="admin-avatar-preview">{settings.avatar_url ? <img src={settings.avatar_url} alt="Current CrownDEX profile"/> : <strong>CDX</strong>}</div><div className="admin-avatar-actions"><div className="admin-upload-box admin-upload-small"><ImageIcon size={20}/><span>Upload your actual profile picture · JPG, PNG, WebP or AVIF · up to 8 MB</span><input type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={e => void uploadFile(e, 'avatar')} disabled={Boolean(uploading)}/></div>{settings.avatar_url && <button type="button" className="admin-outline" onClick={() => setSettings(v => ({ ...v, avatar_url: '' }))}>Remove photo</button>}</div></div></label><label>About introduction<textarea rows={4} maxLength={1200} value={settings.about_intro} onChange={e => setSettings(s=>({...s,about_intro:e.target.value}))} placeholder="I’m CrownDEX, an independent AI filmmaker…"/></label><label>Creative approach<textarea rows={4} maxLength={1200} value={settings.about_secondary} onChange={e => setSettings(s=>({...s,about_secondary:e.target.value}))} placeholder="I shape each film from concept to final cut…"/></label><label>X profile<input type="url" required value={settings.x_profile} onChange={e => setSettings(s=>({...s,x_profile:e.target.value}))}/></label><label>Telegram contact<input type="url" value={settings.telegram_url} onChange={e => setSettings(s=>({...s,telegram_url:e.target.value}))}/></label><label>Personal Discord profile URL<input type="url" value={settings.discord_url || ''} onChange={e => setSettings(s=>({...s,discord_url:e.target.value}))} placeholder="https://discord.com/users/123456789012345678"/><small>Use your personal Discord profile link, not a server invite. Leave blank to hide Discord from the public website.</small></label></div><aside className="admin-identity-preview"><div className="admin-preview-art" style={settings.avatar_url ? { backgroundImage: `url("${settings.avatar_url}")` } : undefined}>{!settings.avatar_url && <strong>CDX</strong>}<span>PROFILE PREVIEW</span></div><p>Your profile photo appears in the hero and creator section.</p></aside></div>
      <section className="admin-panel admin-favicon-panel"><div className="admin-form-head"><div><span className="admin-eyebrow">BROWSER IDENTITY</span><h2>Favicon manager.</h2><p>Choose the small image shown in browser tabs, bookmarks and saved shortcuts. Your profile photo is used automatically unless you upload a separate favicon.</p></div><Sparkles size={24}/></div><div className="admin-favicon-layout"><div className="admin-favicon-preview"><span className="admin-eyebrow">TAB ICON PREVIEW</span><div className="admin-favicon-frame"><img src={settings.favicon_url === '/favicon.svg' ? '/favicon.svg' : settings.favicon_url || settings.avatar_url || '/favicon.svg'} alt="CrownDEX browser favicon preview"/></div><small>{settings.favicon_url === '/favicon.svg' ? 'DEFAULT CROWNDEX ICON' : settings.favicon_url ? 'CUSTOM FAVICON' : settings.avatar_url ? 'USING PROFILE PHOTO' : 'USING DEFAULT CROWNDEX ICON'}</small></div><div className="admin-favicon-controls">{!faviconColumnReady && <div className="admin-favicon-migration"><strong>One-time database update required</strong><p>Run <code>supabase/crowndex_favicon_manager.sql</code> in Supabase Dashboard → SQL Editor, then refresh this page. Your existing profile and other admin features will continue working before the migration.</p></div>}<div className="admin-upload-box admin-upload-small"><ImageIcon size={21}/><span>Upload favicon · PNG, JPG or WebP · up to 8 MB · auto-cropped to 256 × 256 PNG</span><input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => void uploadFile(e, 'favicon')} disabled={!faviconColumnReady || Boolean(uploading)}/></div>{uploading === 'favicon' && <div className="admin-upload-progress"><span><i style={{width:`${uploadProgress}%`}}/></span><small>{uploadProgress}%</small></div>}<div className="admin-favicon-actions"><button type="button" className="admin-outline" onClick={() => setSettings(v => ({ ...v, favicon_url: '' }))} disabled={!settings.favicon_url || settings.favicon_url === '/favicon.svg'}>Use profile photo</button><button type="button" className="admin-outline" onClick={() => setSettings(v => ({ ...v, favicon_url: '/favicon.svg' }))} disabled={settings.favicon_url === '/favicon.svg'}>Use CrownDEX SVG</button></div><p>Choose a custom image, use your current profile photo, or restore the original CrownDEX SVG. Save Profile to publish changes.</p></div></div></section>
      <div className="admin-form-actions"><button className="admin-action" type="submit" disabled={busy || Boolean(uploading)}><Save size={17}/> Save profile</button></div></form>}
    </main></div>
  </div>;
}
