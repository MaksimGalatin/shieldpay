import { KeyboardAvoidingView, ScrollView, View } from 'react-native'
import type { PropsWithChildren } from 'react'
import { cn } from 'heroui-native/utils'

type ShellUiPageProps = PropsWithChildren<{
  centered?: boolean
  contentClassName?: string
  contentContainerClassName?: string
}>

export function ShellUiPage({ centered, contentClassName, contentContainerClassName, children }: ShellUiPageProps) {
  // The keyboard used to cover the shop address field and its button (found on an emulator, 23 Dec 2026).
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView
        className="flex-1 bg-white dark:bg-black"
        contentContainerStyle={{ flexGrow: 1 }}
        contentContainerClassName={cn(
          'gap-6 px-4 py-2',
          {
            'flex-grow justify-center ': centered,
          },
          contentContainerClassName,
        )}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
      >
        <View className={cn('gap-6', contentClassName)}>{children}</View>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}
