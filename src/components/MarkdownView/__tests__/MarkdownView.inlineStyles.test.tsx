import React from 'react';

import {EnrichedMarkdownText} from 'react-native-enriched-markdown';

import {render} from '../../../../jest/test-utils';

import {MarkdownView} from '../MarkdownView';

// Regression test for upstream a-ghorbani/pocketpal-ai#1070: a reply with
// "**bold**, *italic*, ~~crossed out~~" showed every word the same.
//
// The shared Jest mock renders the raw markdown string, so it cannot show
// whether bold, italic and strikethrough survive. This file renders the
// library's real JS component instead, which normalizes our markdownStyle and
// md4c flags exactly as the native view receives them, and asserts on the
// props of that native view (the last boundary Jest can reach).
const RealEnrichedMarkdownText = jest.requireActual(
  'react-native-enriched-markdown/src/native/EnrichedMarkdownText',
).default;

const spy = EnrichedMarkdownText as unknown as jest.Mock;

const REPLY = '**bold**, *italic*, ~~crossed out~~';

const renderNativeProps = (variant: 'body' | 'reasoning') => {
  const {UNSAFE_root} = render(
    <MarkdownView
      markdownText={REPLY}
      maxMessageWidth={300}
      variant={variant}
    />,
  );
  // The host view the library hands to native (EnrichedMarkdown for the
  // GitHub flavor, EnrichedMarkdownText for commonmark).
  const [nativeView] = UNSAFE_root.findAll(
    node => typeof node.type === 'string' && 'markdownStyle' in node.props,
  );
  return nativeView.props;
};

describe('MarkdownView inline styles reaching the native view', () => {
  beforeEach(() => {
    spy.mockImplementation(props => <RealEnrichedMarkdownText {...props} />);
  });

  afterEach(() => {
    spy.mockReset();
  });

  it.each(['body', 'reasoning'] as const)(
    'keeps bold, italic and strikethrough for the %s variant',
    variant => {
      const {markdown, markdownStyle, md4cFlags, isGFM} =
        renderNativeProps(variant);

      // The reply reaches the parser unchanged.
      expect(markdown).toBe(REPLY);

      // ~~text~~ is parsed only in the GitHub flavor (md4c strikethrough flag),
      // and single tildes stay strikethrough while subscript is off.
      expect(isGFM).toBe(true);
      expect(md4cFlags.subscript).toBe(false);
      // __text__ stays bold instead of turning into underline.
      expect(md4cFlags.underline).toBe(false);

      // Bold and italic reach the native spans.
      expect(markdownStyle.strong.fontWeight).toBe('bold');
      expect(markdownStyle.em.fontStyle).toBe('italic');

      // The strike line is drawn in the reply's text colour.
      expect(markdownStyle.strikethrough.color).toBe(
        markdownStyle.paragraph.color,
      );
    },
  );
});
