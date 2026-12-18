import React, {forwardRef, memo} from 'react';
import type {ScrollViewProps} from 'react-native';
import {
  BottomSheetScrollView,
  type BottomSheetScrollViewMethods,
} from '@gorhom/bottom-sheet';
import type {BottomSheetScrollViewProps} from '@gorhom/bottom-sheet/src/components/bottomSheetScrollable/types';

type ChainedCallbacks = 'onScroll' | 'onLayout' | 'onContentSizeChange';

export type SheetScrollViewProps = Omit<
  BottomSheetScrollViewProps,
  'ref' | 'children' | ChainedCallbacks
> &
  Pick<ScrollViewProps, 'children' | ChainedCallbacks>;

const SheetScrollViewComponent = forwardRef<
  BottomSheetScrollViewMethods,
  SheetScrollViewProps
>(({children, ...props}, ref) => (
  <BottomSheetScrollView {...props} ref={ref} scrollsChildToFocus={false}>
    {children}
  </BottomSheetScrollView>
));

SheetScrollViewComponent.displayName = 'SheetScrollView';

export const SheetScrollView = memo(SheetScrollViewComponent);
