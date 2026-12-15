export interface SubjectPageItem {
  id: string;
  name: string;
  description?: string | null;
  price?: number;
  is_active?: boolean;
  category_id?: string;
  created_at?: string;
  lectureCount?: number;
  categories?: { id: string; name: string; color?: string | null } | null;
}

export interface CategoryPageItem {
  id: string;
  name: string;
}

export default {};
