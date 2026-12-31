import {Parser} from 'expr-eval-fork';

import {TalentEngine, TalentResult, ToolDefinition} from './types';

const MAX_EXPRESSION_LENGTH = 2000;

export class CalculateEngine implements TalentEngine {
  readonly name = 'calculate';
  // allowMemberAccess: false blocks the `(0).constructor.constructor("…")()`
  // sandbox-escape on RN runtimes where Hermes is disabled and a JIT lives
  // behind the Function constructor. Disabling fndef/assignment/concatenate
  // also blocks recursive-function ANRs and exponential string-doubling OOMs.
  private parser: Parser;

  constructor() {
    this.parser = new Parser({
      allowMemberAccess: false,
      operators: {
        fndef: false,
        assignment: false,
        concatenate: false,
      },
    });
    // Support lowercase pi/e alongside the parser's built-in PI/E to match
    // the tool definition examples (e.g. "sin(pi/2)").
    this.parser.consts.pi = Math.PI;
    this.parser.consts.e = Math.E;
  }

  async execute(args: Record<string, any>): Promise<TalentResult> {
    const expression =
      typeof args.expression === 'string' ? args.expression : '';
    if (!expression) {
      return {
        type: 'error',
        summary: 'calculate: missing or empty "expression" argument',
        errorMessage:
          'expression argument is required and must be a non-empty string',
      };
    }
    if (expression.length > MAX_EXPRESSION_LENGTH) {
      return {
        type: 'error',
        summary: 'calculate: expression exceeds maximum length',
        errorMessage: `expression is too long (maximum ${MAX_EXPRESSION_LENGTH} characters)`,
      };
    }

    try {
      const result = this.parser.evaluate(expression);
      const precision =
        typeof args.precision === 'number' &&
        Number.isInteger(args.precision) &&
        args.precision >= 1 &&
        args.precision <= 100
          ? args.precision
          : 10;
      const formatted =
        typeof result === 'number'
          ? parseFloat(result.toPrecision(precision)).toString()
          : String(result);
      return {
        type: 'text',
        summary: `${expression} = ${formatted}`,
      };
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      return {
        type: 'error',
        summary: `calculate: failed to evaluate "${expression}"`,
        errorMessage: errMsg,
      };
    }
  }

  toToolDefinition(): ToolDefinition {
    return {
      type: 'function',
      function: {
        name: 'calculate',
        description:
          'Evaluate a mathematical expression and return the result.',
        parameters: {
          type: 'object',
          properties: {
            expression: {
              type: 'string',
              description:
                'Mathematical expression to evaluate (e.g., "2^10", "sqrt(144)", "sin(pi/2)").',
            },
            precision: {
              type: 'number',
              description: 'Number of significant digits (default: 10).',
            },
          },
          required: ['expression'],
        },
      },
    };
  }
}
