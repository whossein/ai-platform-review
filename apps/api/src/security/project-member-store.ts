import { readDocument } from "../postgres-store.js";
/**
 * Persistent Project Membership & Role-Based Access Control.
 *
 * Persists in `./.data/project-members.json`.
 *
 * Guarantees:
 *  - Unique (projectId, userId) constraint.
 *  - Strict role assignments: OWNER, MANAGER, REVIEWER, VIEWER.
 *  - Atomic writes and consistent state.
 *  - Global ADMIN privilege evaluation: system administrators inherit full access across all projects.
 */

import { AtomicJson } from "../atomic-json.js";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  ProjectMember,
  ProjectRole,
  ProjectPermission,
  SafeUser,
  ProjectId,
  IsoTimestamp,
} from "@ai-review/core";
import { PROJECT_ROLE_PERMISSIONS } from "@ai-review/core";

interface MembersFileSchema {
  members: Record<string, ProjectMember>; // memberId -> ProjectMember
}

export class ProjectMemberStore {
  private readonly filePath: string;
  private readonly dirPath: string;
  private members: Record<string, ProjectMember> = {};
  private readonly storage = new AtomicJson<Record<string, ProjectMember>>(
    () => this.load(),
    () => ({ ...this.members }),
    draft => { this.members = draft; },
    () => this.filePath,
    draft => ({ members: draft }),
  );

  constructor(storageDir = "./.data") {
    this.dirPath = path.resolve(storageDir);
    this.filePath = path.join(this.dirPath, "project-members.json");
  }

  private async load(): Promise<void> {
    try {
      await fs.mkdir(this.dirPath, { recursive: true });
      const raw = await readDocument(this.filePath);
      const parsed: MembersFileSchema = JSON.parse(raw);
      this.members = parsed.members || {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.members = {};
    }
  }

  /**
   * Add a user to a project with a specific ProjectRole.
   */
  async addMember(
    projectId: ProjectId,
    userId: string,
    projectRole: ProjectRole
  ): Promise<ProjectMember> {
    return this.storage.update(async (draft, save) => {

      const existing = Object.values(draft).find(
        (m) => m.projectId === projectId && m.userId === userId
      );
      if (existing) {
        const err = new Error(`User is already a member of this project.`);
        (err as any).status = 409;
        (err as any).code = "MEMBER_ALREADY_EXISTS";
        throw err;
      }

      const now = new Date().toISOString() as IsoTimestamp;
      const memberId = `pm_${Date.now()}_${randomBytes(4).toString("hex")}`;

      const member: ProjectMember = {
        id: memberId,
        projectId,
        userId,
        projectRole,
        createdAt: now,
        updatedAt: now,
      };

      draft[memberId] = member;
      save();
      return member;
    });
  }

  /**
   * Update a user's role inside a project.
   */
  async updateMemberRole(
    projectId: ProjectId,
    userId: string,
    projectRole: ProjectRole
  ): Promise<ProjectMember> {
    return this.storage.update(async (draft, save) => {

      const existing = Object.values(draft).find(
        (m) => m.projectId === projectId && m.userId === userId
      );
      if (!existing) {
        const err = new Error(`Membership record not found for user in this project.`);
        (err as any).status = 404;
        throw err;
      }

      const now = new Date().toISOString() as IsoTimestamp;
      const updated: ProjectMember = {
        ...existing,
        projectRole,
        updatedAt: now,
      };

      draft[existing.id] = updated;
      save();
      return updated;
    });
  }

  /**
   * Remove a user from a project.
   */
  async removeMember(projectId: ProjectId, userId: string): Promise<void> {
    return this.storage.update(async (draft, save) => {

      const existing = Object.values(draft).find(
        (m) => m.projectId === projectId && m.userId === userId
      );
      if (!existing) {
        const err = new Error(`Membership record not found.`);
        (err as any).status = 404;
        throw err;
      }

      delete draft[existing.id];
      save();
    });
  }

  /**
   * Retrieve single membership record.
   */
  async getMember(
    projectId: ProjectId,
    userId: string
  ): Promise<ProjectMember | null> {
    await this.storage.ready();
    const found = Object.values(this.members).find(
      (m) => m.projectId === projectId && m.userId === userId
    );
    return found || null;
  }

  /**
   * List all members of a project.
   */
  async listProjectMembers(projectId: ProjectId): Promise<ProjectMember[]> {
    await this.storage.ready();
    return Object.values(this.members).filter((m) => m.projectId === projectId);
  }

  /**
   * List all projects a user is assigned to.
   */
  async listUserMemberships(userId: string): Promise<ProjectMember[]> {
    await this.storage.ready();
    return Object.values(this.members).filter((m) => m.userId === userId);
  }

  /**
   * Get user's role in a project. Returns null if not a member.
   */
  async getUserProjectRole(
    projectId: ProjectId,
    userId: string
  ): Promise<ProjectRole | null> {
    const member = await this.getMember(projectId, userId);
    return member ? member.projectRole : null;
  }

  /**
   * Authorize a user against a project permission.
   * System administrators always pass.
   */
  async checkPermission(
    projectId: ProjectId,
    user: SafeUser,
    permission: ProjectPermission
  ): Promise<boolean> {
    if (user.role === "ADMIN") {
      return true;
    }

    const role = await this.getUserProjectRole(projectId, user.id);
    if (!role) {
      return false;
    }

    const allowedPermissions = PROJECT_ROLE_PERMISSIONS[role] || [];
    return allowedPermissions.includes(permission);
  }
}
