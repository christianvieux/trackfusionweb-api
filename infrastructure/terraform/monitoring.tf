locals {
  monitoring_alert_email_enabled = var.enable_standalone_ec2 && var.monitoring_alert_email != ""
}

moved {
  from = aws_cloudwatch_metric_alarm.instance_status
  to   = aws_cloudwatch_metric_alarm.instance_status[0]
}

moved {
  from = aws_cloudwatch_metric_alarm.high_cpu
  to   = aws_cloudwatch_metric_alarm.high_cpu[0]
}

resource "aws_sns_topic" "alerts" {
  count = local.monitoring_alert_email_enabled ? 1 : 0

  name = "TrackFusionWeb-Alerts"
}

resource "aws_sns_topic_subscription" "email" {
  count = local.monitoring_alert_email_enabled ? 1 : 0

  topic_arn = aws_sns_topic.alerts[0].arn
  protocol  = "email"
  endpoint  = var.monitoring_alert_email
}

resource "aws_cloudwatch_metric_alarm" "instance_status" {
  count = var.enable_standalone_ec2 ? 1 : 0

  alarm_name          = "TrackFusionWeb-API-StatusCheckFailed"
  alarm_description   = "The TrackFusionWeb API EC2 instance failed an AWS status check."
  namespace           = "AWS/EC2"
  metric_name         = "StatusCheckFailed"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "missing"
  alarm_actions       = local.monitoring_alert_email_enabled ? [aws_sns_topic.alerts[0].arn] : []
  ok_actions          = local.monitoring_alert_email_enabled ? [aws_sns_topic.alerts[0].arn] : []

  dimensions = {
    InstanceId = aws_instance.standalone[count.index].id
  }
}

resource "aws_cloudwatch_metric_alarm" "high_cpu" {
  count = var.enable_standalone_ec2 ? 1 : 0

  alarm_name          = "TrackFusionWeb-API-HighCPU"
  alarm_description   = "The TrackFusionWeb API EC2 instance averaged at least 80% CPU for 15 minutes."
  namespace           = "AWS/EC2"
  metric_name         = "CPUUtilization"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  threshold           = 80
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "missing"
  alarm_actions       = local.monitoring_alert_email_enabled ? [aws_sns_topic.alerts[0].arn] : []
  ok_actions          = local.monitoring_alert_email_enabled ? [aws_sns_topic.alerts[0].arn] : []

  dimensions = {
    InstanceId = aws_instance.standalone[count.index].id
  }
}
