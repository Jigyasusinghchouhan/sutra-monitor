// terraform-provider-sutra manages Sutra Monitor servers, checks and notification channels.
package main

import (
	"context"
	"flag"
	"log"

	"github.com/hashicorp/terraform-plugin-framework/providerserver"
	"github.com/sutra-monitor/terraform-provider-sutra/internal/provider"
)

var version = "dev"

func main() {
	var debug bool
	flag.BoolVar(&debug, "debug", false, "run with debugger support")
	flag.Parse()
	err := providerserver.Serve(context.Background(), provider.New(version), providerserver.ServeOpts{
		Address: "registry.terraform.io/sutra-monitor/sutra",
		Debug:   debug,
	})
	if err != nil {
		log.Fatal(err)
	}
}
