import apiFetch from '@/api/client';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSecurityProtection } from '@/hooks/useSecurityProtection';
import type { SecureViewerProps } from '@/interfaces/secureviewer';
import { AlertTriangle, ChevronLeft, ChevronRight, Download, Lock, Maximize, Minimize, Shield, ZoomIn, ZoomOut } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

// pdf.js is large — only download it when a lecture actually contains a PDF.
const PdfCanvasViewer = lazy(() => import('@/components/PdfCanvasViewer'));

type SlidePathLike = {
  slide_number?: number;
  slideNumber?: number;
  storage_path?: string;
  storagePath?: string;
};

type FullscreenElementLike = HTMLDivElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
};

type DocumentWithFullscreenFallbacks = Document & {
  webkitExitFullscreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenElement?: Element | null;
  msFullscreenElement?: Element | null;
};

// Backend issues 300s signed URLs; treat them as stale a little early.
const SIGNED_URL_TTL_MS = 270_000;

const SecureViewer = ({ lectureId, slides }: SecureViewerProps) => {
  const { user } = useAuth();
  const [currentSlide, setCurrentSlide] = useState(0);
  const [slideUrls, setSlideUrls] = useState<Record<number, string>>({});
  const [slideTypes, setSlideTypes] = useState<Record<number, 'pdf' | 'image'>>({});
  const [zoom, setZoom] = useState(1);
  const [isBlurred, setIsBlurred] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [warningMessage, setWarningMessage] = useState('');
  const [warningType, setWarningType] = useState<'warning' | 'error'>('warning');
  const viewerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageCache = useRef<Map<number, HTMLImageElement>>(new Map());
  const urlFetchedAt = useRef<Map<number, number>>(new Map());

  const resolveSlidePath = useCallback((slide: SlidePathLike | null | undefined) => {
    return slide?.storage_path || slide?.storagePath || '';
  }, []);

  const extractDriveFileId = useCallback((value: string) => {
    const input = value.trim();
    if (!input) return '';

    const driveMatch = input.match(/(?:drive:|\/d\/|id=)([a-zA-Z0-9_-]{10,})/);
    if (driveMatch?.[1]) return driveMatch[1];

    if (/^[a-zA-Z0-9_-]{10,}$/.test(input)) return input;

    return input;
  }, []);

  const resolveSlideNumber = useCallback((slide: SlidePathLike | null | undefined, fallbackIndex: number) => {
    return slide?.slide_number ?? slide?.slideNumber ?? fallbackIndex + 1;
  }, []);

  // Sort slides by slide_number
  const sortedSlides = useMemo(
    () => [...slides].sort((a, b) => resolveSlideNumber(a, 0) - resolveSlideNumber(b, 0)),
    [slides, resolveSlideNumber],
  );

  // Security warning handler
  const showSecurityWarning = useCallback((message: string, type: 'warning' | 'error' = 'warning') => {
    setWarningMessage(message);
    setWarningType(type);
    setTimeout(() => setWarningMessage(''), 3000);
  }, []);
  useSecurityProtection({
    onSecurityWarning: (msg) => showSecurityWarning(msg, 'error'),
    onBlurChange: setIsBlurred,
  });

  // Generate signed URLs for slides with short expiry
  const getSignedUrl = useCallback(async (storagePath: string, slideIndex: number) => {
    if (!storagePath) return null;
    try {
      // Support Drive paths stored as "drive:<fileId>" by fetching authenticated blob
      if (storagePath.startsWith('drive:')) {
        const fileId = extractDriveFileId(storagePath);
        const res = await apiFetch(`/external/drive/${encodeURIComponent(fileId)}/stream`);
        if (!res.ok) throw new Error('Failed to fetch Drive file');
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        // Store object URL and set slide URL. Mark type based on blob mime
        setSlideUrls((prev) => ({ ...prev, [slideIndex]: objectUrl }));
        setSlideTypes((prev) => ({ ...prev, [slideIndex]: blob.type === 'application/pdf' ? 'pdf' : 'image' }));
        return objectUrl;
      }

      const response = await apiFetch(`/storage/lecture-slides/signed-url?path=${encodeURIComponent(storagePath)}`);
      const body = await response.json();

      if (!response.ok || !body?.success || !body?.data?.signedUrl) {
        throw new Error(body?.message || 'Failed to create signed URL');
      }

      const signedUrl = body.data.signedUrl as string;
      urlFetchedAt.current.set(slideIndex, Date.now());
      setSlideUrls((prev) => ({ ...prev, [slideIndex]: signedUrl }));
      // mark PDF by url if it looks like a PDF
      const isPdf = String(signedUrl).toLowerCase().includes('.pdf') || String(storagePath).toLowerCase().endsWith('.pdf');
      setSlideTypes((prev) => ({ ...prev, [slideIndex]: isPdf ? 'pdf' : 'image' }));
      return signedUrl;
    } catch (e) {
      console.error('Error building slide URL:', e);
      return null;
    }
  }, [extractDriveFileId]);

  // Signed URLs are only re-requested when a slide is viewed after expiry — no background
  // polling, so the backend is hit only while someone is actually navigating slides.
  const isUrlStale = useCallback((slideIndex: number) => {
    const fetchedAt = urlFetchedAt.current.get(slideIndex);
    return fetchedAt !== undefined && Date.now() - fetchedAt > SIGNED_URL_TTL_MS;
  }, []);

  const downloadCurrentPdf = useCallback(async () => {
    const slideIndex = currentSlide;
    const storagePath = resolveSlidePath(sortedSlides[slideIndex]);
    if (!storagePath) {
      toast.error('This slide does not have a downloadable file.');
      return;
    }

    setIsDownloading(true);
    try {
      let url = slideUrls[slideIndex];
      if (!url || isUrlStale(slideIndex)) {
        url = (await getSignedUrl(storagePath, slideIndex)) || '';
      }
      if (!url) throw new Error('Could not get a download link for this PDF.');

      const response = await fetch(url);
      if (!response.ok) throw new Error(`PDF download failed (${response.status}).`);

      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = `lecture-${lectureId}-slide-${resolveSlideNumber(sortedSlides[slideIndex], slideIndex)}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      console.error('Error downloading PDF:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to download PDF.');
    } finally {
      setIsDownloading(false);
    }
  }, [currentSlide, getSignedUrl, isUrlStale, lectureId, resolveSlideNumber, resolveSlidePath, slideUrls, sortedSlides]);

  // Cleanup any object URLs created for Drive blobs (on unmount only; revoking on every
  // slideUrls change would break Drive slides the user navigates back to)
  const slideUrlsRef = useRef(slideUrls);
  slideUrlsRef.current = slideUrls;
  useEffect(() => {
    return () => {
      Object.values(slideUrlsRef.current).forEach((url) => {
        try {
          if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
        } catch {
          // ignore — URL may already be revoked
        }
      });
    };
  }, []);

  // Render slide to canvas (prevents direct image access)
  const renderSlideToCanvas = useCallback(
    (imageUrl: string, slideIndex: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Check if image is already cached
      let img = imageCache.current.get(slideIndex);
      
      if (!img) {
        img = new Image();
        img.crossOrigin = 'anonymous';
        imageCache.current.set(slideIndex, img);
      }

      let drawn = false;
      const drawImage = () => {
        if (drawn) return;
        drawn = true;

        // Set canvas size to match image aspect ratio
        const containerWidth = canvas.parentElement?.clientWidth || 800;
        const containerHeight = canvas.parentElement?.clientHeight || 450;
        
        const imgRatio = img!.width / img!.height;
        const containerRatio = containerWidth / containerHeight;

        let drawWidth, drawHeight;
        if (imgRatio > containerRatio) {
          drawWidth = containerWidth;
          drawHeight = containerWidth / imgRatio;
        } else {
          drawHeight = containerHeight;
          drawWidth = containerHeight * imgRatio;
        }

        canvas.width = drawWidth;
        canvas.height = drawHeight;

        // Clear and draw
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img!, 0, 0, drawWidth, drawHeight);

        // Add watermark directly on canvas
        const watermarkText = `${user?.email || 'Protected'} • ${new Date().toISOString()}`;
        ctx.save();
        ctx.globalAlpha = 0.06;
        ctx.font = '14px monospace';
        ctx.fillStyle = '#000000';
        ctx.rotate(-15 * Math.PI / 180);

        // Draw watermark pattern
        for (let y = -200; y < canvas.height + 200; y += 80) {
          for (let x = -200; x < canvas.width + 400; x += 350) {
            ctx.fillText(watermarkText, x, y);
          }
        }
        ctx.restore();
      };

      img.onload = drawImage;
      if (img.src !== imageUrl) img.src = imageUrl;
      if (img.complete && img.naturalWidth > 0) drawImage();
    },
    [user?.email]
  );

  // Preload current and adjacent slides
  useEffect(() => {
    const loadSlides = async () => {
      const indicesToLoad = [currentSlide - 1, currentSlide, currentSlide + 1].filter(
        (i) => i >= 0 && i < sortedSlides.length
      );

      for (const index of indicesToLoad) {
        const storagePath = resolveSlidePath(sortedSlides[index]);
        if (storagePath && (!slideUrls[index] || isUrlStale(index))) {
          await getSignedUrl(storagePath, index);
        }
      }
    };

    loadSlides();
  }, [currentSlide, sortedSlides, slideUrls, getSignedUrl, resolveSlidePath, isUrlStale]);

  // Render current slide to canvas when URL is available
  useEffect(() => {
    if (slideUrls[currentSlide]) {
      renderSlideToCanvas(slideUrls[currentSlide], currentSlide);
    }
  }, [currentSlide, slideUrls, renderSlideToCanvas]);

  // Navigation handlers
  const goToNextSlide = useCallback(() => {
    if (currentSlide < sortedSlides.length - 1) {
      setCurrentSlide((prev) => prev + 1);
    }
  }, [currentSlide, sortedSlides.length]);

  const goToPrevSlide = useCallback(() => {
    if (currentSlide > 0) {
      setCurrentSlide((prev) => prev - 1);
    }
  }, [currentSlide]);

  // Keyboard navigation (only for arrow keys, security handled by hook)
  useEffect(() => {
    const handleNavigation = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        goToPrevSlide();
      } else if (e.key === 'ArrowRight') {
        goToNextSlide();
      }
    };

    document.addEventListener('keydown', handleNavigation);
    return () => document.removeEventListener('keydown', handleNavigation);
  }, [goToNextSlide, goToPrevSlide]);

  const zoomIn = () => setZoom(Math.min(zoom + 0.25, 3));
  const zoomOut = () => setZoom(Math.max(zoom - 0.25, 0.5));

  // Fullscreen handlers
  const toggleFullscreen = async () => {
    if (!viewerRef.current) return;
    const fullscreenElement = viewerRef.current as FullscreenElementLike;
    const documentWithFallbacks = document as DocumentWithFullscreenFallbacks;

    try {
      if (!isFullscreen) {
        if (viewerRef.current.requestFullscreen) {
          await viewerRef.current.requestFullscreen();
        } else if (fullscreenElement.webkitRequestFullscreen) {
          await fullscreenElement.webkitRequestFullscreen();
        } else if (fullscreenElement.msRequestFullscreen) {
          await fullscreenElement.msRequestFullscreen();
        }
      } else {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (documentWithFallbacks.webkitExitFullscreen) {
          await documentWithFallbacks.webkitExitFullscreen();
        } else if (documentWithFallbacks.msExitFullscreen) {
          await documentWithFallbacks.msExitFullscreen();
        }
      }
    } catch (error) {
      console.error('Error toggling fullscreen:', error);
    }
  };

  // Listen for fullscreen changes
  useEffect(() => {
    const handleFullscreenChange = () => {
      const documentWithFallbacks = document as DocumentWithFullscreenFallbacks;
      setIsFullscreen(!!(
        document.fullscreenElement ||
        documentWithFallbacks.webkitFullscreenElement ||
        documentWithFallbacks.msFullscreenElement
      ));
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('msfullscreenchange', handleFullscreenChange);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('msfullscreenchange', handleFullscreenChange);
    };
  }, []);

  // Dynamic watermark text
  const watermarkText = useMemo(
    () => `${user?.email || 'Protected'} • ${new Date().toLocaleString()}`,
    [user?.email]
  );

  const isPdfSlide = slideTypes[currentSlide] === 'pdf';

  if (sortedSlides.length === 0) {
    return (
      <div className="flex items-center justify-center h-96 bg-muted rounded-xl">
        <p className="text-muted-foreground">No slides available for this lecture.</p>
      </div>
    );
  }

  return (
    <div
      ref={viewerRef}
      className={`relative bg-card rounded-xl border border-border shadow-medium overflow-hidden secure-viewer ${
        isFullscreen ? 'fixed inset-0 z-[9999] rounded-none' : ''
      }`}
      onDragStart={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
      onCopy={(e) => e.preventDefault()}
    >
      {/* Security Warning Overlay */}
      {warningMessage && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 animate-fade-in">
          <div
            className={`flex items-center gap-2 px-4 py-2 rounded-lg shadow-lg ${
              warningType === 'error'
                ? 'bg-destructive text-destructive-foreground'
                : 'bg-yellow-500 text-white'
            }`}
          >
            <AlertTriangle className="w-4 h-4" />
            <span className="text-sm font-medium">{warningMessage}</span>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex items-center justify-between p-3 border-b border-border bg-muted/50">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-primary" />
          <span className="text-sm text-muted-foreground">Protected Content</span>
          <Lock className="w-3 h-3 text-muted-foreground" />
        </div>

        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={zoomOut} disabled={zoom <= 0.5}>
            <ZoomOut className="w-4 h-4" />
          </Button>
          <span className="text-sm text-muted-foreground min-w-[4rem] text-center">
            {Math.round(zoom * 100)}%
          </span>
          <Button variant="ghost" size="icon" onClick={zoomIn} disabled={zoom >= 3}>
            <ZoomIn className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="icon" onClick={toggleFullscreen} title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}>
            {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
          </Button>
          {isPdfSlide && (
            <Button
              variant="ghost"
              size="icon"
              onClick={downloadCurrentPdf}
              disabled={isDownloading}
              title="Download PDF"
              aria-label="Download PDF"
            >
              <Download className="w-4 h-4" />
            </Button>
          )}
        </div>

        <div className="text-sm text-muted-foreground">
          Slide {currentSlide + 1} of {sortedSlides.length}
        </div>
      </div>

      {/* Slide Display - Using Canvas for security */}
      <div
        className={`relative ${
          isFullscreen ? 'h-[calc(100vh-120px)]' : isPdfSlide ? 'h-[75vh]' : 'aspect-[16/9]'
        } bg-background overflow-hidden transition-all duration-300 ${isBlurred ? 'blur-xl' : ''}`}
      >
        {isPdfSlide && slideUrls[currentSlide] ? (
          // PDFs are drawn with pdf.js (handles its own zoom/scroll) — an <iframe> doesn't
          // render PDFs on phones/tablets.
          <Suspense fallback={null}>
            <PdfCanvasViewer url={slideUrls[currentSlide]} watermarkText={watermarkText} zoom={zoom} />
          </Suspense>
        ) : (
        <div
          className="absolute inset-0 flex items-center justify-center"
          style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
        >
          {isPdfSlide ? null : (
            <canvas
              ref={canvasRef}
              className="max-w-full max-h-full secure-canvas"
              style={{
                pointerEvents: 'none',
              }}
            />
          )}
        </div>
        )}

        {/* Loading indicator */}
        {!slideUrls[currentSlide] && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/50">
            <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        {/* Additional Watermark Overlay (HTML layer) */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden watermark-overlay">
          <div className="absolute inset-0 flex flex-wrap items-center justify-center gap-20 -rotate-12 opacity-[0.04]">
            {Array.from({ length: 30 }).map((_, i) => (
              <span
                key={i}
                className="text-foreground text-xs font-mono whitespace-nowrap"
                style={{ userSelect: 'none' }}
              >
                {watermarkText}
              </span>
            ))}
          </div>
        </div>

        {/* Blur overlay for content protection */}
        {isBlurred && (
          <div
            className="absolute inset-0 flex items-center justify-center bg-background/90 backdrop-blur-3xl cursor-pointer z-10"
            onClick={() => setIsBlurred(false)}
          >
            <div className="text-center">
              <Shield className="w-16 h-16 text-primary mx-auto mb-4" />
              <h3 className="text-xl font-semibold text-foreground mb-2">Content Protected</h3>
              <p className="text-muted-foreground mb-4">Click to continue viewing</p>
              <Button variant="outline" size="sm">
                Resume Viewing
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Navigation */}
      <div className="flex items-center justify-center gap-4 p-4 border-t border-border bg-muted/50">
        <Button
          variant="outline"
          size="icon"
          onClick={goToPrevSlide}
          disabled={currentSlide === 0}
        >
          <ChevronLeft className="w-4 h-4" />
        </Button>

        <div className="flex items-center gap-1 max-w-md overflow-x-auto py-2">
          {sortedSlides.length <= 15 ? (
            sortedSlides.map((_, index) => (
              <button
                key={index}
                onClick={() => setCurrentSlide(index)}
                className={`w-2 h-2 rounded-full transition-all flex-shrink-0 ${
                  index === currentSlide
                    ? 'bg-primary w-4'
                    : 'bg-muted-foreground/30 hover:bg-muted-foreground/50'
                }`}
              />
            ))
          ) : (
            <span className="text-sm text-muted-foreground">
              {currentSlide + 1} / {sortedSlides.length}
            </span>
          )}
        </div>

        <Button
          variant="outline"
          size="icon"
          onClick={goToNextSlide}
          disabled={currentSlide === sortedSlides.length - 1}
        >
          <ChevronRight className="w-4 h-4" />
        </Button>
      </div>

      {/* Invisible overlay to block interactions */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ zIndex: 1 }}
        onContextMenu={(e) => e.preventDefault()}
      />
    </div>
  );
};

export default SecureViewer;
