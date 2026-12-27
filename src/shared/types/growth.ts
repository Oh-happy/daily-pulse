import type { LocalMonthString } from './common';

export type GrowthMilestoneCategory =
  | 'skill'
  | 'delivery'
  | 'breakthrough'
  | 'habit'
  | 'leadership';

export type GrowthMilestoneStatus = 'pending' | 'accepted' | 'dismissed';

export interface GrowthMilestone {
  id: string;
  periodKey: LocalMonthString;
  title: string;
  category: GrowthMilestoneCategory;
  description: string;
  evidence: string;
  status: GrowthMilestoneStatus;
  adoptedAt: string | null;
  createdAt: string;
}

export interface CreateGrowthMilestoneInput {
  periodKey: LocalMonthString;
  title: string;
  category: GrowthMilestoneCategory;
  description: string;
  evidence?: string;
  status?: GrowthMilestoneStatus;
}
