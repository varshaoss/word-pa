// Document structure for creation
export interface Section {
  heading: string;
  content: string;
}

// Tasks the orchestrator sends to sub-agents
export interface CreateDocumentTask {
  filename: string;
  title: string;
  sections: Section[];
  preferences?: UserPreferences;
}

export interface ReadDocumentTask {
  filePath: string;
  instruction: string;
}

export interface EditDocumentTask {
  filePath: string;
  instruction: string;
  preferences?: UserPreferences;
}

export interface WebSearchTask {
  query: string;
  maxResults: number;
}

// What every sub-agent returns to the orchestrator
export interface AgentResult {
  success: boolean;
  summary: string;
  filePath?: string;
  content?: string;
  error?: string;
}

// User preferences persisted in memory
export interface UserPreferences {
  font?: string;
  fontSize?: number;
  tone?: "formal" | "casual" | "technical";
  margins?: "narrow" | "normal" | "wide";
}

// Document history entry saved after each create/edit
export interface DocumentHistoryEntry {
  filePath: string;
  description: string;
  createdAt: string;
  action: "created" | "edited" | "improved";
}

// The full memory state saved to disk
export interface MemoryState {
  preferences: UserPreferences;
  documentHistory: DocumentHistoryEntry[];
}
