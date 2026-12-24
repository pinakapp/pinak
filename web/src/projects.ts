import { useQuery } from '@tanstack/react-query';
import { api } from './api';

// Projekt in der Liste (GET /api/projects): myRole = Bezug der angemeldeten Person (lead = Leitung, auch ruhend; member = in mindestens einem Board; null = nur als Administrator sichtbar),
// lead = Leitung wirksam (Projektrolle UND Gruppe der Projektleiter), orphaned = keine wirksame Leitung (der Administrator kann eine ernennen)
export type Project = { id: string; name: string; timeTracking: boolean; myRole: 'lead' | 'member' | null; lead: boolean; memberCount: number; boardCount: number; leads: string[]; orphaned: boolean; canCreateBoards: boolean; storage?: Storage };
// Speicher der Anhänge (nur für Projektleitung und Administratoren): Bytes; quota 0 = keine Grenze; free = was noch hochgeladen werden kann (null = unbegrenzt); diskLow = der Server ist knapper als das Kontingent
export type Storage = { used: number; quota: number; free: number | null; diskLow: boolean };
type Person = { userId: string; name: string; email?: string | null; color?: number | null; avatar?: string | null };
export type ProjectLead = Person & { active: boolean }; // active = in der Gruppe der Projektleiter (sonst ruht die Leitung)
export type ProjectPerson = Person & { boards: { id: string; name: string; role: 'editor' | 'viewer' }[] }; // wer in welchem Board ist (nur für Projektleitung und Administratoren)
export type ProjectDetail = { id: string; name: string; myRole: 'lead' | 'member' | null; lead: boolean; admin: boolean; orphaned: boolean; canCreateBoards: boolean; timeTracking: boolean; reportPeople: boolean; runningTimers: number; exportBytes: number | null; leads: ProjectLead[]; people: ProjectPerson[]; boards: { id: string; name: string; icon?: string | null; iconBg?: string | null; bg?: string | null }[] };

export const useProjects = (enabled = true) => useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/projects'), enabled, staleTime: 5000 });
export const useProject = (id: string | null | undefined) => useQuery({ queryKey: ['project', id], queryFn: () => api<ProjectDetail>(`/projects/${id}`), enabled: !!id });
