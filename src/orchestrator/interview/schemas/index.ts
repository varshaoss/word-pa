import { prdSchema } from "./prd";

export type FieldSpec = {
  name: string;
  description: string;
  exampleQuestions: string[];
};

export type InterviewSchema = {
  type: string;
  docTitle: string;
  fields: FieldSpec[];
  outlineTemplate: string;
};

export const interviewSchemas: Record<string, InterviewSchema> = {
  prd: prdSchema,
};

export function listInterviewTypes(): string[] {
  return Object.keys(interviewSchemas);
}

export function getInterviewSchema(type: string): InterviewSchema | undefined {
  return interviewSchemas[type];
}
