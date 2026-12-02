import { GroupMemberRole, GroupVisibility, PostType } from '@prisma/client';
import { z } from 'zod';

export const createGroupZodSchema = z.object({
  name: z
    .string({ required_error: 'Group name is required' })
    .min(2, 'Group name must be at least 2 characters')
    .max(100, 'Group name cannot exceed 100 characters'),
  slug: z
    .string({ required_error: 'Group slug is required' })
    .min(2, 'Slug must be at least 2 characters')
    .max(80, 'Slug cannot exceed 80 characters')
    .regex(/^[a-z0-9-]+$/, 'Slug can only contain lowercase letters, numbers, and hyphens'),
  description: z.string().max(1000).optional(),
  visibility: z.nativeEnum(GroupVisibility).optional(),
  avatarUrl: z.string().optional(),
  coverUrl: z.string().optional(),
});

export const updateGroupZodSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  slug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  description: z.string().max(1000).optional().nullable(),
  visibility: z.nativeEnum(GroupVisibility).optional(),
  avatarUrl: z.string().optional().nullable(),
  coverUrl: z.string().optional().nullable(),
});

export const changeMemberRoleZodSchema = z.object({
  role: z.nativeEnum(GroupMemberRole),
});

export const createGroupPostZodSchema = z
  .object({
    content: z.string().max(5000, 'Post content cannot exceed 5000 characters').optional(),
    type: z.nativeEnum(PostType).optional(),
    mediaUrls: z.array(z.string()).optional().default([]),
    mediaLayout: z.string().optional().default('COLLAGE'),
    feeling: z.string().optional(),
    duaId: z.string().uuid().optional(),
    duaData: z
      .object({
        title: z.string().optional(),
        transliteration: z.string().optional(),
        meaning: z.string().optional(),
        meaningBangla: z.string().optional(),
        fadilah: z.string().optional(),
        arabicText: z.string().optional(),
      })
      .optional(),
    bloodRequestId: z.string().uuid().optional(),
    bloodRequestData: z
      .object({
        patientName: z.string().min(1, 'Patient name is required'),
        patientAge: z.number().int().optional(),
        problem: z.string().optional(),
        bloodGroup: z.string(),
        units: z.number().int().min(1).optional().default(1),
        hospitalName: z.string().min(1, 'Hospital name is required'),
        country: z.string().optional(),
        countryCode: z.string().optional(),
        state: z.string().optional().nullable(),
        city: z.string().optional().nullable(),
        location: z.string().min(1, 'Location is required'),
        contactNumber: z.string().min(1, 'Contact number is required'),
        alternateContact: z.string().optional(),
        neededDate: z.string(),
        forMyself: z.boolean().optional(),
        note: z.string().optional(),
      })
      .optional(),
  })
  .passthrough();

export const inviteToGroupZodSchema = z.object({
  targetUserId: z.string().uuid('Invalid target user ID'),
});
