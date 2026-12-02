import { GroupMemberRole, GroupVisibility, PostType } from '@prisma/client';

export interface ICreateGroupInput {
  name: string;
  slug: string;
  description?: string;
  visibility?: GroupVisibility;
  avatarUrl?: string;
  coverUrl?: string;
}

export interface IUpdateGroupInput {
  name?: string;
  slug?: string;
  description?: string;
  visibility?: GroupVisibility;
  avatarUrl?: string;
  coverUrl?: string;
}

export interface IChangeMemberRoleInput {
  role: GroupMemberRole;
}

export interface ICreateGroupPostInput {
  content?: string;
  type?: PostType;
  mediaUrls?: string[];
  mediaLayout?: string;
  feeling?: string;
  duaId?: string;
  duaData?: {
    title?: string;
    transliteration?: string;
    meaning?: string;
    meaningBangla?: string;
    fadilah?: string;
    arabicText?: string;
  };
  bloodRequestId?: string;
  bloodRequestData?: {
    patientName: string;
    patientAge?: number;
    problem?: string;
    bloodGroup: string;
    units?: number;
    hospitalName: string;
    location: string;
    contactNumber: string;
    alternateContact?: string;
    neededDate: string | Date;
    forMyself?: boolean;
  };
}
