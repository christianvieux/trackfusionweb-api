resource "aws_security_group" "api" {
  name        = "TrackFusionWeb-API-SG"
  description = "TrackFusionWeb API: public HTTP/HTTPS and restricted SSH"
  vpc_id      = data.aws_vpc.default.id

  tags = {
    Name        = "TrackFusionWeb-API-SG"
    Environment = "production"
  }
}

resource "aws_vpc_security_group_ingress_rule" "ssh" {
  security_group_id = aws_security_group.api.id
  description       = "SSH from current developer IP"
  ip_protocol       = "tcp"
  from_port         = 22
  to_port           = 22
  cidr_ipv4         = var.developer_ssh_cidr
}

resource "aws_vpc_security_group_ingress_rule" "http" {
  security_group_id = aws_security_group.api.id
  description       = "Public HTTP"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id = aws_security_group.api.id
  description       = "Public HTTPS"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "all_ipv4" {
  security_group_id = aws_security_group.api.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

removed {
  from = aws_eip_association.api

  lifecycle {
    destroy = true
  }
}

removed {
  from = aws_eip.api

  lifecycle {
    destroy = true
  }
}

# A stable address keeps standalone DNS valid across EC2 stop/start cycles.
resource "aws_eip" "standalone" {
  count  = var.enable_standalone_ec2 ? 1 : 0
  domain = "vpc"

  tags = {
    Name        = "TrackFusionWeb-API-EIP"
    Environment = "production"
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_eip_association" "standalone" {
  count = var.enable_standalone_ec2 ? 1 : 0

  allocation_id = aws_eip.standalone[0].id
  instance_id   = aws_instance.standalone[0].id
}
