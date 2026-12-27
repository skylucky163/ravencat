import React from 'react';
import { type Href, useRouter } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { ImageGenerationScreen } from '@features/media';

export default function ImageGenerationRoute() {
  const router = useRouter();
  const isActive = useIsFocused();
  return <ImageGenerationScreen isActive={isActive} onBack={() => router.back()}
    onManageModels={() => router.push('/auxiliary-models/capabilities/image_generation' as Href)} />;
}
