const path = require('node:path');
const cdk = require('aws-cdk-lib');
const s3 = require('aws-cdk-lib/aws-s3');
const cloudfront = require('aws-cdk-lib/aws-cloudfront');
const origins = require('aws-cdk-lib/aws-cloudfront-origins');
const s3deploy = require('aws-cdk-lib/aws-s3-deployment');
const route53 = require('aws-cdk-lib/aws-route53');
const targets = require('aws-cdk-lib/aws-route53-targets');
const acm = require('aws-cdk-lib/aws-certificatemanager');
const lambda = require('aws-cdk-lib/aws-lambda');
const logs = require('aws-cdk-lib/aws-logs');
const apigw = require('aws-cdk-lib/aws-apigatewayv2');
const integrations = require('aws-cdk-lib/aws-apigatewayv2-integrations');

const DOMAIN = 'sidequester.aws.giuliovaccari.it';
const ZONE = 'aws.giuliovaccari.it';
const ZONE_ID = 'Z08788173CZC2PM1CQDUQ';
const CERT_ARN = 'arn:aws:acm:us-east-1:854656252703:certificate/d8ee417b-e7e9-45f6-a008-07a3cf631483';

class SidequesterStack extends cdk.Stack {
  constructor(scope, id, props) {
    super(scope, id, props);

    const bucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // The API (pairing, invites, push notifications): one Lambda, reached same-origin at /api/* through CloudFront.
    // Its Google credentials come from workload identity federation, so there is no key to store (backend/wif.json).
    const api = new lambda.Function(this, 'Api', {
      functionName: 'sidequester-api',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../backend/dist')),
      memorySize: 512,
      timeout: cdk.Duration.seconds(20),
      logGroup: new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    const httpApi = new apigw.HttpApi(this, 'HttpApi', {
      createDefaultStage: false,
      defaultIntegration: new integrations.HttpLambdaIntegration('ApiIntegration', api),
    });
    // a hard ceiling on cost and abuse: a tiny two-person app never needs more than this (the only stage, so no unthrottled path)
    new apigw.HttpStage(this, 'ApiStage', {
      httpApi, stageName: 'v1', autoDeploy: true,
      throttle: { burstLimit: 20, rateLimit: 10 },
    });

    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      domainNames: [DOMAIN],
      certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', CERT_ARN),
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      additionalBehaviors: {
        '/api/*': {
          origin: new origins.HttpOrigin(`${httpApi.apiId}.execute-api.${this.region}.amazonaws.com`, { originPath: '/v1' }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
      },
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: '/index.html' },
      ],
    });

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'HostedZone', {
      hostedZoneId: ZONE_ID,
      zoneName: ZONE,
    });
    const alias = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution));
    new route53.ARecord(this, 'AliasA', { zone, recordName: 'sidequester', target: alias });
    new route53.AaaaRecord(this, 'AliasAaaa', { zone, recordName: 'sidequester', target: alias });

    new s3deploy.BucketDeployment(this, 'DeploySite', {
      sources: [s3deploy.Source.asset(path.join(__dirname, '../../dist'))],
      destinationBucket: bucket,
      distribution,
      distributionPaths: ['/*'],
      prune: true,
    });

    new cdk.CfnOutput(this, 'Url', { value: `https://${DOMAIN}` });
  }
}

module.exports = { SidequesterStack };
