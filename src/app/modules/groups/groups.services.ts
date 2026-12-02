import { GroupVisibility, NotificationType } from '@prisma/client';
import httpStatus from 'http-status-codes';
import { GroupsService } from '../../../modules/groups/groups.service';
import AppError from '../../utils/appError';
import { prisma } from '../../config/prisma';
import { cacheService } from '../../config/cache';
import { ICreateGroupInput, ICreateGroupPostInput, IUpdateGroupInput } from './groups.interface';
import { notificationsServices } from '../notifications/notifications.services';
import { pointsServices } from '../points/points.services';

const serviceInstance = new GroupsService(prisma as any);

const invalidateGroupCache = async (groupId?: string, slug?: string) => {
  try {
    await cacheService.delPattern('groups:discover:*');
    await cacheService.delPattern('groups:my:*');
    await cacheService.delPattern('search:*');
    if (groupId) {
      await cacheService.delPattern(`groups:${groupId}:*`);
      await cacheService.delPattern(`groups:id:${groupId}:*`);
    }
    if (slug) {
      await cacheService.delPattern(`groups:slug:${slug}:*`);
    }
  } catch (err: any) {
    console.warn('Groups cache invalidation failed:', err.message);
  }
};

const createGroup = async (userId: string, dto: ICreateGroupInput) => {
  const result = await serviceInstance.createGroup(userId, dto as any);
  await invalidateGroupCache(result.id, result.slug);
  try {
    if (result?.id) {
      await pointsServices.awardTaskPoints({
        userId,
        taskCode: 'CREATE_GROUP',
        sourceKey: `CREATE_GROUP:${result.id}`,
        metadata: { groupId: result.id },
      });
    }
  } catch {}
  return result;
};

const discoverGroups = (query: any, viewerId?: string) => {
  const cacheKey = `groups:discover:${JSON.stringify(query)}:${viewerId || 'anon'}`;
  return cacheService.remember(cacheKey, 60, () =>
    serviceInstance.discoverGroups(
      {
        cursor: query.cursor,
        limit: query.limit ? Number(query.limit) : undefined,
        search: query.search,
        visibility: query.visibility,
      },
      viewerId,
    ),
  );
};

const getMyGroups = (userId: string, query: any) => {
  const cacheKey = `groups:my:${userId}:${JSON.stringify(query)}`;
  return cacheService.remember(cacheKey, 60, () =>
    serviceInstance.getMyGroups(userId, {
      cursor: query.cursor,
      limit: query.limit ? Number(query.limit) : undefined,
      search: query.search,
      visibility: query.visibility,
    }),
  );
};

const getGroupById = (groupId: string, viewerId?: string) => {
  const cacheKey = `groups:id:${groupId}:${viewerId || 'anon'}`;
  return cacheService.remember(cacheKey, 120, () =>
    serviceInstance.getGroupById(groupId, viewerId),
  );
};

const getGroupBySlug = (slug: string, viewerId?: string) => {
  const cacheKey = `groups:slug:${slug}:${viewerId || 'anon'}`;
  return cacheService.remember(cacheKey, 120, () =>
    serviceInstance.getGroupBySlug(slug, viewerId),
  );
};

const updateGroup = async (groupId: string, userId: string, dto: IUpdateGroupInput) => {
  const result = await serviceInstance.updateGroup(groupId, userId, dto as any);
  await invalidateGroupCache(groupId, result.slug);
  return result;
};

const deleteGroup = async (groupId: string, userId: string) => {
  const result = await serviceInstance.deleteGroup(groupId, userId);
  await invalidateGroupCache(groupId);
  return result;
};

const joinGroup = async (groupId: string, userId: string) => {
  const result = await serviceInstance.joinGroup(groupId, userId);
  await invalidateGroupCache(groupId);
  try {
    if ((result as any)?.status === 'MEMBER') {
      await pointsServices.awardTaskPoints({
        userId,
        taskCode: 'JOIN_GROUP',
        sourceKey: `JOIN_GROUP:${userId}:${groupId}`,
        metadata: { groupId },
      });
    }
  } catch {}
  return result;
};

const cancelJoinRequest = async (groupId: string, userId: string) => {
  const result = await serviceInstance.cancelJoinRequest(groupId, userId);
  await invalidateGroupCache(groupId);
  return result;
};

const leaveGroup = async (groupId: string, userId: string) => {
  const result = await serviceInstance.leaveGroup(groupId, userId);
  await invalidateGroupCache(groupId);
  return result;
};

const getMembers = (groupId: string, query: any, viewerId?: string) => {
  const cacheKey = `groups:${groupId}:members:${JSON.stringify(query)}:${viewerId || 'anon'}`;
  return cacheService.remember(cacheKey, 60, () =>
    serviceInstance.getMembers(
      groupId,
      {
        cursor: query.cursor,
        limit: query.limit ? Number(query.limit) : undefined,
        search: query.search,
        role: query.role,
      },
      viewerId,
    ),
  );
};

const getJoinRequests = (groupId: string, query: any, userId: string) =>
  serviceInstance.getJoinRequests(
    groupId,
    {
      cursor: query.cursor,
      limit: query.limit ? Number(query.limit) : undefined,
      search: query.search,
    },
    userId,
  );

const acceptJoinRequest = async (groupId: string, requestId: string, userId: string) => {
  const reqRecord = await prisma.groupJoinRequest.findUnique({
    where: { id: requestId },
    select: { userId: true },
  });
  const result = await serviceInstance.acceptJoinRequest(groupId, requestId, userId);
  await invalidateGroupCache(groupId);
  try {
    if (reqRecord?.userId) {
      await pointsServices.awardTaskPoints({
        userId: reqRecord.userId,
        taskCode: 'JOIN_GROUP',
        sourceKey: `JOIN_GROUP:${reqRecord.userId}:${groupId}`,
        metadata: { groupId },
      });
    }
  } catch {}
  return result;
};

const rejectJoinRequest = async (groupId: string, requestId: string, userId: string) => {
  const result = await serviceInstance.rejectJoinRequest(groupId, requestId, userId);
  await invalidateGroupCache(groupId);
  return result;
};

const removeMember = async (groupId: string, targetUserId: string, userId: string) => {
  const result = await serviceInstance.removeMember(groupId, targetUserId, userId);
  await invalidateGroupCache(groupId);
  return result;
};

const changeMemberRole = async (groupId: string, targetUserId: string, role: any, userId: string) => {
  const result = await serviceInstance.changeMemberRole(groupId, targetUserId, role, userId);
  await invalidateGroupCache(groupId);
  return result;
};

const getMembershipStatus = (groupId: string, viewerId?: string) => {
  const cacheKey = `groups:${groupId}:status:${viewerId || 'anon'}`;
  return cacheService.remember(cacheKey, 60, () =>
    serviceInstance.getMembershipStatus(groupId, viewerId),
  );
};

const getGroupPosts = (groupId: string, query: any, viewerId?: string) => {
  const cacheKey = `groups:${groupId}:posts:${JSON.stringify(query)}:${viewerId || 'anon'}`;
  return cacheService.remember(cacheKey, 30, () =>
    serviceInstance.getGroupPosts(
      groupId,
      {
        cursor: query.cursor,
        limit: query.limit ? Number(query.limit) : undefined,
        search: query.search,
      },
      viewerId,
    ),
  );
};

const createGroupPost = async (groupId: string, userId: string, dto: ICreateGroupPostInput) => {
  const result = await serviceInstance.createGroupPost(groupId, userId, dto as any);
  await invalidateGroupCache(groupId);
  try {
    await cacheService.delPattern('feed:*');
  } catch (e) {}
  return result;
};

const inviteFriendToGroup = async (
  groupId: string,
  inviterId: string,
  targetUserId: string,
) => {
  if (inviterId === targetUserId) {
    throw new AppError(httpStatus.BAD_REQUEST, 'You cannot invite yourself to a group');
  }

  const group = await prisma.group.findUnique({
    where: { id: groupId },
    select: { id: true, name: true, slug: true, visibility: true },
  });
  if (!group) {
    throw new AppError(httpStatus.NOT_FOUND, 'Group not found');
  }

  if (group.visibility === GroupVisibility.PRIVATE) {
    const inviterMembership = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: inviterId } },
      select: { id: true },
    });
    if (!inviterMembership) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        'Only group members can invite friends to a private group',
      );
    }
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: { id: true },
  });
  if (!targetUser) {
    throw new AppError(httpStatus.NOT_FOUND, 'Friend user not found');
  }

  const existingMember = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: targetUserId } },
    select: { id: true },
  });
  if (existingMember) {
    return {
      invited: false,
      alreadyMember: true,
      alreadyInvited: false,
      message: 'User is already a member of this group',
    };
  }

  const entityIdentifiers = [group.slug, group.id].filter(Boolean) as string[];
  const existingInvite = await prisma.notification.findFirst({
    where: {
      recipientId: targetUserId,
      actorId: inviterId,
      entityType: 'GROUP_INVITE',
      entityId: { in: entityIdentifiers },
      isRead: false,
    },
    select: { id: true },
  });

  if (existingInvite) {
    return {
      invited: true,
      alreadyMember: false,
      alreadyInvited: true,
      message: 'Group invitation already sent',
    };
  }

  await notificationsServices.createNotification({
    recipientId: targetUserId,
    actorId: inviterId,
    type: NotificationType.SYSTEM,
    title: group.name,
    message: `invited you to join "${group.name}".`,
    entityId: group.slug || group.id,
    entityType: 'GROUP_INVITE',
  });

  return {
    invited: true,
    alreadyMember: false,
    alreadyInvited: false,
    message: 'Group invitation sent',
  };
};

const getSentGroupInvites = async (groupId: string, inviterId: string) => {
  const group = await prisma.group.findUnique({
    where: { id: groupId },
    select: { id: true, slug: true },
  });
  if (!group) {
    return { invitedUserIds: [] as string[] };
  }

  const entityIdentifiers = [group.slug, group.id].filter(Boolean) as string[];
  const rows = await prisma.notification.findMany({
    where: {
      actorId: inviterId,
      entityType: 'GROUP_INVITE',
      entityId: { in: entityIdentifiers },
      isRead: false,
    },
    select: { recipientId: true },
  });

  return {
    invitedUserIds: Array.from(new Set(rows.map((r) => r.recipientId))),
  };
};

export const groupsServices = {
  createGroup,
  discoverGroups,
  getMyGroups,
  getGroupById,
  getGroupBySlug,
  updateGroup,
  deleteGroup,
  joinGroup,
  cancelJoinRequest,
  leaveGroup,
  getMembers,
  getJoinRequests,
  acceptJoinRequest,
  rejectJoinRequest,
  removeMember,
  changeMemberRole,
  getMembershipStatus,
  getGroupPosts,
  createGroupPost,
  inviteFriendToGroup,
  getSentGroupInvites,
};
