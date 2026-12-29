import dns from 'dns';
import mongoose from 'mongoose';
import { env } from './env';

async function connectDatabase() {
  const atlasUrl = env.ATLAS_URL;

  try {
    // Attempting to bypass local DNS SRV blocking
    dns.setServers(['8.8.8.8', '1.1.1.1']);
  } catch (err) {
    console.warn('DNS override failed, using system defaults.');
  }

  await mongoose.connect(atlasUrl, {
    serverSelectionTimeoutMS: 10000,
    // a write counts as done only when most of the database's copies have it on disk: losing one of them loses nothing
    writeConcern: { w: 'majority' },
    retryWrites: true,
    // when every connection is busy a request waits this long and is then told to try again, instead of piling up behind the others
    waitQueueTimeoutMS: 15000,
  });

  console.log('MongoDB connected successfully');
}

export default connectDatabase;