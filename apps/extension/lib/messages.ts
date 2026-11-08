import type {
  JobDetail,
  JobFeedbackAction,
  JobList,
  JobListQuery,
  MeResponse,
  PingResult,
  ProfileList,
} from '@job-seeker/contracts';

// The panel asks; the service worker answers. The panel never sees a token and never calls the api itself.
export interface Requests {
  'session.get': MeResponse | null;
  'session.signIn': MeResponse;
  'session.signOut': null;
  'mastra.ping': PingResult;
  'profiles.list': ProfileList;
  'jobs.list': JobList;
  'jobs.get': JobDetail;
  'jobs.setFeedback': null;
}
export type RequestType = keyof Requests;

export interface JobRef {
  profileId: string;
  jobId: string;
}
/** What a request carries, for those that carry anything. */
export interface Inputs {
  'jobs.list': JobListQuery & { profileId: string };
  'jobs.get': JobRef;
  /** A null action takes the feedback back. */
  'jobs.setFeedback': JobRef & { action: JobFeedbackAction | null };
}
export type InputOf<T extends RequestType> = T extends keyof Inputs ? Inputs[T] : undefined;
export interface Message<T extends RequestType = RequestType> {
  type: T;
  input: InputOf<T>;
}

export type ErrorCode = 'signed_out' | 'cancelled' | 'unreachable' | 'failed';
export type Reply<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; message: string };
