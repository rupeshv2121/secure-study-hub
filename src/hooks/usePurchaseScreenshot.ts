import apiFetch from '@/api/client';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

export const usePurchaseScreenshot = (purchaseId: string | null) => {
  const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    if (!purchaseId) {
      setScreenshotUrl(null);
      setLoading(false);
      return;
    }

    setScreenshotUrl(null);
    setLoading(true);
    const fetchScreenshot = async () => {
      try {
        const response = await apiFetch(
          `/purchases/${encodeURIComponent(purchaseId)}/screenshot`,
        );
        const body = await response.json();
        if (!response.ok || !body?.success) {
          throw new Error(body?.message || 'Failed to load payment screenshot');
        }
        if (active) setScreenshotUrl(body?.data?.screenshotUrl || null);
      } catch (error) {
        console.error('Failed to load payment screenshot', error);
        if (active) {
          toast.error(
            error instanceof Error
              ? error.message
              : 'Failed to load payment screenshot',
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    fetchScreenshot();
    return () => {
      active = false;
    };
  }, [purchaseId]);

  return { screenshotUrl, loading };
};
