/** 역할: 수업일지 상세 라우트(/class-logs/{id}) */
import { useLocalSearchParams } from 'expo-router';
import { ClassLogDetailScreenView } from '../../../src/features/class-logs/class-log-detail-screen';

export default function ClassLogDetailRoute() {
  const { id } = useLocalSearchParams<{ id?: string | string[] }>();
  return <ClassLogDetailScreenView id={typeof id === 'string' ? id : ''} />;
}
