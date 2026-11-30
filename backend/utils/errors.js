class AppError extends Error {
  constructor(message, code = 'APP_ERROR', statusCode = 500, details = null) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

class ValidationError extends AppError {
  constructor(message, details = null) {
    super(message, 'VALIDATION_ERROR', 400, details);
  }
}

class SecurityBlockedError extends AppError {
  constructor(message, details = null) {
    super(message, 'SECURITY_BLOCKED', 403, details);
  }
}

class ApprovalRequiredError extends AppError {
  constructor(message, approvalRequest = null) {
    super(message, 'APPROVAL_REQUIRED', 202, approvalRequest);
    this.approvalRequest = approvalRequest;
  }
}

class CancelledError extends AppError {
  constructor(message = 'Execution stopped by user kill switch') {
    super(message, 'EXECUTION_CANCELLED', 499);
  }
}

class StepTimeoutError extends AppError {
  constructor(message = 'Execution step timed out', details = null) {
    super(message, 'STEP_TIMEOUT', 504, details);
  }
}

class AIProviderError extends AppError {
  constructor(message, details = null) {
    super(message, 'AI_PROVIDER_ERROR', 502, details);
  }
}

module.exports = {
  AppError,
  ValidationError,
  SecurityBlockedError,
  ApprovalRequiredError,
  CancelledError,
  StepTimeoutError,
  AIProviderError,
};
