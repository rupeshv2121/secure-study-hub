import apiFetch from "@/api/client";
import { useAuth } from "@/contexts/AuthContext";
import { useEffect, useState } from "react";

export const useSubjectAccess = () => {
  const { user, isAdmin } = useAuth();
  const [purchasedSubjects, setPurchasedSubjects] = useState<Set<string>>(
    new Set(),
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setPurchasedSubjects(new Set());
    setLoading(true);

    if (user) {
      fetchPurchases();
    } else {
      setPurchasedSubjects(new Set());
      setLoading(false);
    }
  }, [user]);

  const fetchPurchases = async () => {
    try {
      const res = await apiFetch("/purchases/access");
      const body = await res.json();
      if (!res.ok) throw new Error(body?.message || "Failed to fetch purchases");
      setPurchasedSubjects(new Set(body?.data?.approvedSubjectIds || []));
    } catch (e) {
      console.error("Failed to fetch purchases", e);
      setPurchasedSubjects(new Set());
    }
    setLoading(false);
  };

  const hasAccess = (
    subjectId: string | null,
    isFreePreview: boolean = false,
  ): boolean => {
    // Admins have access to everything
    if (isAdmin) return true;

    // No subject = free access (backward compatibility)
    if (!subjectId) return true;

    // Free preview lectures are accessible
    if (isFreePreview) return true;

    // Check if user has purchased the subject
    return purchasedSubjects.has(subjectId);
  };

  const hasPurchased = (subjectId: string): boolean => {
    return purchasedSubjects.has(subjectId);
  };

  const refreshPurchases = () => {
    if (user) {
      fetchPurchases();
    }
  };

  return {
    purchasedSubjects,
    loading,
    hasAccess,
    hasPurchased,
    refreshPurchases,
  };
};
