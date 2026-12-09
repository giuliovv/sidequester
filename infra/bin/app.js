const cdk = require('aws-cdk-lib');
const { SidequesterStack } = require('../lib/sidequester-stack');

new SidequesterStack(new cdk.App(), 'Sidequester', {
  env: { account: '854656252703', region: 'us-east-1' },
});
